import * as React from 'react';
import { View } from 'react-native';
import Svg, { Defs, LinearGradient, Path, Polygon, Stop } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import { t } from '@/text';
import type { LeaderboardAchievementKey, LeaderboardShelfItem, LeaderboardShelfKey } from '@/sync/apiLeaderboard';
import { leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';
import { leaderboardAchievementLabel } from './leaderboardTheme';
import { arcDash, PROGRESS_ARC, PROGRESS_FILL } from './progressMotion';

type ShelfIcon = 'calendar-outline' | 'phone-portrait-outline' | 'sparkles-outline' | 'megaphone-outline' | 'rocket-outline' | 'diamond-outline' | 'flame-outline' | 'share-social-outline';

const ICONS: Record<LeaderboardShelfKey, ShelfIcon> = {
    fullAttendance: 'calendar-outline',
    triChannel: 'phone-portrait-outline',
    highPurity: 'sparkles-outline',
    firstPromoted: 'megaphone-outline',
    breakout: 'rocket-outline',
    hundredCrystals: 'diamond-outline',
    streakFlame: 'flame-outline',
    sharePioneer: 'share-social-outline',
};

export function leaderboardShelfLabel(key: LeaderboardShelfKey): string {
    if (key === 'streakFlame') return t('lmc.leaderboard.achStreakFlame');
    if (key === 'sharePioneer') return t('lmc.leaderboard.achSharePioneer');
    return leaderboardAchievementLabel(key);
}

export function leaderboardShelfMissingHint(item: LeaderboardShelfItem): string {
    const params = item.missingHintParams;
    switch (item.key) {
        case 'fullAttendance': return t('lmc.leaderboard.achMissingFullAttendance', params);
        case 'triChannel': return t('lmc.leaderboard.achMissingTriChannel', params);
        case 'highPurity': return t('lmc.leaderboard.achMissingHighPurity', params);
        case 'firstPromoted': return t('lmc.leaderboard.achMissingFirstPromoted', params);
        case 'breakout': return t('lmc.leaderboard.achMissingBreakout', params);
        case 'hundredCrystals': return t('lmc.leaderboard.achMissingHundredCrystals', params);
        case 'streakFlame': return t('lmc.leaderboard.achMissingStreakFlame', params);
        default: return t('lmc.leaderboard.achMissingSharePioneer', params);
    }
}

/** A small pill for one earned fun achievement (kept for compact contexts). */
export const AchievementBadge = React.memo(function AchievementBadge({ achievement }: { achievement: LeaderboardAchievementKey }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const label = leaderboardAchievementLabel(achievement);
    return (
        <View
            testID={`leaderboard-achievement-${achievement}`}
            accessibilityRole="text"
            accessibilityLabel={label}
            style={[styles.pill, { backgroundColor: colors.brandSoft, borderColor: colors.brandBorder }]}
        >
            <Ionicons name={ICONS[achievement]} size={12} color={colors.brandInk} />
            <Text numberOfLines={1} style={[styles.text, { color: colors.brandInk }]}>{label}</Text>
        </View>
    );
});

export function AchievementList({ achievements }: { achievements: readonly LeaderboardAchievementKey[] }) {
    if (achievements.length === 0) return null;
    return (
        <View style={styles.list}>
            {achievements.map((key) => <AchievementBadge key={key} achievement={key} />)}
        </View>
    );
}

const HEX = '20,2 37,11.5 37,30.5 20,40 3,30.5 3,11.5';

function TrophyTile({ item }: { item: LeaderboardShelfItem }) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const metal = palette.metals[item.tierMetal];
    const id = `trophy${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const label = leaderboardShelfLabel(item.key);
    const hint = item.unlocked ? t('lmc.leaderboard.shelfUnlocked') : leaderboardShelfMissingHint(item);
    return (
        <View
            testID={`leaderboard-trophy-${item.key}`}
            accessibilityRole="image"
            accessibilityLabel={`${label} · ${hint}`}
            accessibilityState={{ disabled: !item.unlocked }}
            style={[
                styles.tile,
                item.unlocked
                    ? { backgroundColor: theme.colors.surface, borderColor: metal.rim, borderStyle: 'solid' }
                    : { backgroundColor: palette.frost, borderColor: palette.frostBorder, borderStyle: 'dashed' },
            ]}
        >
            <View style={styles.tileMedal}>
                <Svg width={40} height={42} viewBox="0 0 40 42" style={StyleSheet.absoluteFill as object}>
                    <Defs>
                        <LinearGradient id={id} x1="0" y1="0" x2="1" y2="1">
                            <Stop offset="0" stopColor={metal.hi} />
                            <Stop offset="0.55" stopColor={metal.mid} />
                            <Stop offset="1" stopColor={metal.lo} />
                        </LinearGradient>
                    </Defs>
                    {item.unlocked ? (
                        <>
                            <Polygon points={HEX} fill={`url(#${id})`} stroke={metal.rim} strokeWidth={1.2} strokeLinejoin="round" />
                            <Path d="M8,12 L19,5.5" stroke={metal.hi} strokeWidth={1.4} strokeLinecap="round" />
                        </>
                    ) : (
                        <Polygon points={HEX} fill="none" stroke={palette.frostBorder} strokeWidth={1.2} strokeDasharray="3 3" strokeLinejoin="round" />
                    )}
                </Svg>
                <Ionicons
                    name={ICONS[item.key]}
                    size={16}
                    color={item.unlocked ? (palette.dark ? palette.onChampagne : metal.rim) : theme.colors.textSecondary}
                />
            </View>
            <Text numberOfLines={1} style={[styles.tileLabel, { color: item.unlocked ? theme.colors.text : theme.colors.textSecondary }]}>{label}</Text>
            {item.unlocked ? (
                <Text numberOfLines={1} style={[styles.tileHint, { color: metal.ink }]}>{hint}</Text>
            ) : (
                <>
                    <View style={[styles.tileTrack, { backgroundColor: palette.frostBorder }]}>
                        <View testID={`leaderboard-trophy-progress-${item.key}`} {...PROGRESS_FILL} style={{ width: `${Math.round(item.progress * 100)}%`, backgroundColor: palette.champagne, borderRadius: 2 }} />
                    </View>
                    <Text numberOfLines={2} style={[styles.tileHint, { color: theme.colors.textSecondary }]}>{hint}</Text>
                </>
            )}
        </View>
    );
}

/** Eight framed museum tiles (4×2, 2×4 on narrow): glowing metal medallions when earned, frosted dashed silhouettes with progress when not. */
export function TrophyCabinet({ items, columns = 4 }: { items: readonly LeaderboardShelfItem[]; columns?: 2 | 4 }) {
    const { theme } = useUnistyles();
    return (
        <View testID="leaderboard-trophy-cabinet" style={[styles.cabinet, { borderColor: theme.colors.divider }]}>
            {items.map((item) => (
                <View key={item.key} style={[styles.tileCell, { width: columns === 4 ? '25%' : '50%' }]}>
                    <TrophyTile item={item} />
                </View>
            ))}
        </View>
    );
}

/**
 * The gauge arc in viewBox units: a half circle standing on a flat baseline, with the same margin
 * on every side. Flat ends keep track and fill flush: a round cap would hang below the baseline,
 * leaving a grey stub beside a nearly full arc and a gold dot on an empty one.
 */
const GAUGE = { r: 42, stroke: 7, margin: 4.5 } as const;
const GAUGE_BASE = GAUGE.margin + GAUGE.stroke / 2 + GAUGE.r;
const GAUGE_WIDTH = 2 * GAUGE_BASE;
const GAUGE_HEIGHT = GAUGE_BASE + GAUGE.margin;
const GAUGE_ARC = `M${GAUGE_BASE - GAUGE.r},${GAUGE_BASE} A${GAUGE.r},${GAUGE.r} 0 0 1 ${GAUGE_BASE + GAUGE.r},${GAUGE_BASE}`;

/** Semicircular Crystal Purity gauge with the CP figure and its B/T · H breakdown. */
export function PurityGauge({ purity, breakdown, size = 168 }: { purity: number; breakdown: string | null; size?: number }) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const id = `cp${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const ratio = Math.max(0, Math.min(1, Number.isFinite(purity) ? purity : 0));
    const length = Math.PI * GAUGE.r;
    const scale = size / GAUGE_WIDTH;
    const height = Math.round(GAUGE_HEIGHT * scale);
    return (
        <View testID="leaderboard-purity-gauge" accessibilityRole="progressbar" accessibilityValue={{ min: 0, max: 100, now: Math.round(ratio * 100) }} style={styles.gauge}>
            <View style={{ width: size, height }}>
                <Svg width={size} height={height} viewBox={`0 0 ${GAUGE_WIDTH} ${GAUGE_HEIGHT}`}>
                    <Defs>
                        <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
                            <Stop offset="0" stopColor={palette.metals.gold.lo} />
                            <Stop offset="0.5" stopColor={palette.metals.gold.mid} />
                            <Stop offset="1" stopColor={palette.metals.gold.hi} />
                        </LinearGradient>
                    </Defs>
                    <Path d={GAUGE_ARC} fill="none" stroke={palette.frostBorder} strokeWidth={GAUGE.stroke} strokeLinecap="butt" />
                    {ratio > 0 ? (
                        <Path d={GAUGE_ARC} fill="none" stroke={`url(#${id})`} strokeWidth={GAUGE.stroke} strokeLinecap="butt" {...arcDash(length, ratio)} {...PROGRESS_ARC} />
                    ) : null}
                </Svg>
                <View style={[styles.gaugeCenter, { bottom: Math.round(GAUGE.margin * scale) + 6 }]} pointerEvents="none">
                    <Text style={[styles.gaugeValue, size < 160 && styles.gaugeValueSmall, { color: theme.colors.text }]}>{`CP ${Math.round(ratio * 100)}%`}</Text>
                </View>
            </View>
            {breakdown ? <Text testID="leaderboard-profile-purity" style={[styles.gaugeText, { color: theme.colors.textSecondary }]}>{breakdown}</Text> : null}
        </View>
    );
}

const styles = StyleSheet.create(() => ({
    list: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
    pill: { flexDirection: 'row', alignItems: 'center', gap: 4, minHeight: 22, paddingHorizontal: 8, borderRadius: 11, borderWidth: 1, flexShrink: 0 },
    text: { fontSize: 11, lineHeight: 15, ...Typography.default('semiBold') },
    cabinet: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'stretch', borderWidth: 1, borderRadius: 14, padding: 4 },
    tileCell: { padding: 4 },
    tile: { flexGrow: 1, borderWidth: 1, borderRadius: 10, paddingVertical: 10, paddingHorizontal: 6, alignItems: 'center', gap: 4, minHeight: 124 },
    tileMedal: { width: 40, height: 42, alignItems: 'center', justifyContent: 'center' },
    tileLabel: { fontSize: 11, lineHeight: 15, textAlign: 'center', ...Typography.default('semiBold') },
    tileHint: { fontSize: 11, lineHeight: 14, textAlign: 'center', ...Typography.default() },
    tileTrack: { alignSelf: 'stretch', height: 3, borderRadius: 2, flexDirection: 'row', overflow: 'hidden', marginHorizontal: 4 },
    gauge: { alignItems: 'center', gap: 6 },
    gaugeCenter: { position: 'absolute', left: 0, right: 0, alignItems: 'center' },
    gaugeValue: { fontSize: 20, lineHeight: 26, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    gaugeValueSmall: { fontSize: 16, lineHeight: 22 },
    gaugeText: { fontSize: 12, lineHeight: 16, textAlign: 'center', ...Typography.default() },
}));
