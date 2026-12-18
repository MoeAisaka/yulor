import * as React from 'react';
import { View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import { t } from '@/text';
import { entryMedals, type LeaderboardBoardKey, type RankedLeaderboardEntry } from '@/sync/apiLeaderboard';
import { AxisMedal } from './AxisMedal';
import { InitialAvatar, TierBadge } from './ChaseBar';
import { formatBoardValue, leaderboardBoardLabel, leaderboardMedalColors } from './leaderboardTheme';

const ENTRANCE = { duration: 240, easing: Easing.bezier(0.16, 1, 0.3, 1) };

/** Compositor-only staggered fade + 8px rise (never uses Reanimated layout `entering`, which leaves `position: absolute` on web). */
function PodiumSlot({ place, first, narrow, reducedMotion, children }: {
    place: 1 | 2 | 3;
    first: boolean;
    narrow: boolean;
    reducedMotion: boolean;
    children: React.ReactNode;
}) {
    const opacity = useSharedValue(reducedMotion ? 1 : 0);
    const translateY = useSharedValue(reducedMotion ? 0 : 8);
    React.useEffect(() => {
        if (reducedMotion) {
            opacity.value = 1;
            translateY.value = 0;
            return;
        }
        const delayMs = (place - 1) * 60;
        opacity.value = withDelay(delayMs, withTiming(1, ENTRANCE));
        translateY.value = withDelay(delayMs, withTiming(0, ENTRANCE));
    }, [place, reducedMotion, opacity, translateY]);
    const animatedStyle = useAnimatedStyle(() => ({
        opacity: opacity.value,
        transform: [{ translateY: translateY.value }],
    }));
    return (
        <Animated.View style={[styles.slot, !narrow && first && styles.slotFirst, animatedStyle]}>
            {children}
        </Animated.View>
    );
}

/**
 * Top three. Wide: 2-1-3 with the winner raised 12px under a crown; narrow: a compact row of
 * three. Cards fade and rise in 60ms apart; the parent remounts this (keyed by board, period
 * and department) so the entrance only plays when those change. Off under reduced motion.
 */
export const Podium = React.memo(function Podium({ top, board, narrow, selectedId, onSelect }: {
    top: RankedLeaderboardEntry[];
    board: LeaderboardBoardKey;
    narrow: boolean;
    selectedId: string | null;
    onSelect: (accountId: string) => void;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const medalColors = leaderboardMedalColors(theme);
    const reducedMotion = useReducedMotion();
    if (top.length === 0) return null;
    const order = narrow || top.length < 3 ? top : [top[1], top[0], top[2]];
    return (
        <View testID="leaderboard-podium" style={[styles.podium, !narrow && styles.podiumWide]}>
            {order.map((row) => {
                const { entry, rank, points } = row;
                const place = Math.min(3, Math.max(1, top.indexOf(row) + 1)) as 1 | 2 | 3;
                const first = place === 1;
                const selected = selectedId === entry.accountId;
                const medals = entryMedals(entry);
                return (
                    <PodiumSlot key={entry.accountId} place={place} first={first} narrow={narrow} reducedMotion={reducedMotion}>
                        <Pressable
                            testID={`leaderboard-podium-${entry.accountId}`}
                            accessibilityRole="button"
                            accessibilityLabel={t('lmc.leaderboard.toggleDetails', { name: entry.displayName })}
                            onPress={() => onSelect(entry.accountId)}
                            style={[
                                styles.card,
                                narrow && styles.cardNarrow,
                                {
                                    backgroundColor: theme.colors.surface,
                                    borderColor: selected || entry.isMe ? colors.brandBorder : theme.colors.divider,
                                    borderTopColor: medalColors[place],
                                },
                            ]}
                        >
                            {first && !narrow ? (
                                <View style={styles.crown}><Ionicons name="trophy" size={16} color={medalColors[1]} /></View>
                            ) : null}
                            <View style={styles.head}>
                                <Text style={[styles.rank, { color: medalColors[place] }]}>{String(rank).padStart(2, '0')}</Text>
                                {!narrow ? <TierBadge entry={entry} compact /> : null}
                            </View>
                            {!narrow ? <InitialAvatar name={entry.displayName} level={entry.tier.level} size={36} /> : null}
                            <Text numberOfLines={1} style={[styles.name, { color: theme.colors.text }]}>{entry.displayName}</Text>
                            {!narrow ? (
                                <Text numberOfLines={1} style={[styles.dept, { color: theme.colors.textSecondary }]}>
                                    {entry.department?.topDeptName ?? t('lmc.leaderboard.unassigned')}
                                </Text>
                            ) : null}
                            <View style={styles.pointsRow}>
                                <Text style={[styles.points, narrow && styles.pointsNarrow, { color: theme.colors.text }]}>{formatBoardValue(board, points)}</Text>
                                {!narrow ? (
                                    <Text numberOfLines={1} style={[styles.unit, { color: theme.colors.textSecondary }]}>
                                        {board === 'total' ? t('lmc.leaderboard.pointsUnit') : leaderboardBoardLabel(board)}
                                    </Text>
                                ) : null}
                            </View>
                            {!narrow && medals.length > 0 ? (
                                <View style={styles.medals}>{medals.slice(0, 6).map((medal) => <AxisMedal key={medal.axis} medal={medal} />)}</View>
                            ) : null}
                        </Pressable>
                    </PodiumSlot>
                );
            })}
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    podium: { flexDirection: 'row', gap: 8, flexShrink: 0, width: '100%' },
    podiumWide: { gap: 12, alignItems: 'flex-end', paddingTop: 12 },
    slot: { flex: 1, minWidth: 0 },
    slotFirst: { marginBottom: 12 },
    card: { borderWidth: 1, borderTopWidth: 3, borderRadius: 14, padding: 14, gap: 6, alignItems: 'flex-start' },
    cardNarrow: { padding: 10, gap: 3 },
    crown: { position: 'absolute', top: -12, alignSelf: 'center', left: '50%', marginLeft: -8 },
    head: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, alignSelf: 'stretch' },
    rank: { fontSize: 20, lineHeight: 24, letterSpacing: -0.4, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    name: { fontSize: 14, lineHeight: 19, alignSelf: 'stretch', ...Typography.default('semiBold') },
    dept: { fontSize: 12, lineHeight: 16, alignSelf: 'stretch', ...Typography.default() },
    pointsRow: { flexDirection: 'row', alignItems: 'baseline', gap: 6, flexWrap: 'wrap' },
    points: { fontSize: 20, lineHeight: 26, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    pointsNarrow: { fontSize: 15, lineHeight: 20 },
    unit: { fontSize: 12, lineHeight: 16, ...Typography.default() },
    medals: { flexDirection: 'row', gap: 4, flexWrap: 'wrap' },
}));
