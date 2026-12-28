import * as React from 'react';
import { Platform, View } from 'react-native';
import Animated, { Easing, useAnimatedStyle, useReducedMotion, useSharedValue, withDelay, withTiming } from 'react-native-reanimated';
import Svg, { Defs, Ellipse, LinearGradient, Path, RadialGradient, Rect, Stop } from 'react-native-svg';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { LeaderboardBoardKey, RankedLeaderboardEntry } from '@/sync/apiLeaderboard';
import { isCustomAvatarFrameId } from '@/sync/apiHonors';
import { useMemberHonor } from '@/sync/useMemberHonors';
import { leaderboardV3Palette, metalForPlace } from '@/utils/lmc/leaderboardV3Tokens';
import { withAlpha } from '@/components/lmc/lmcColors';
import { HonorMemberAvatar, HonorNameBadge } from '@/components/lmc/honors/LeaderboardHonors';
import { formatBoardValue, leaderboardBoardGuide, leaderboardBoardLabel } from './leaderboardTheme';
import { currentMotion } from '@/hooks/usePaneMotion';

const ENTRANCE = { duration: 240, easing: Easing.bezier(0.16, 1, 0.3, 1) };
/** Pedestal heights by place: champagne gold, brushed silver, warm bronze. */
export const PEDESTAL_HEIGHTS = { 1: 112, 2: 80, 3: 62 } as const;
const NARROW_PEDESTAL = { 1: 72, 2: 52, 3: 40 } as const;
/** Space above the winner's avatar for the floating crown and tall avatar frames. */
const CROWN_HEADROOM = 44;

function svgId(raw: string, prefix: string): string {
    return `${prefix}${raw.replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

/** Compositor-only staggered fade + 8px rise (never Reanimated layout `entering`, which leaves `position: absolute` on web). */
function PodiumSlot({ place, reducedMotion, children }: { place: 1 | 2 | 3; reducedMotion: boolean; children: React.ReactNode }) {
    const opacity = useSharedValue(reducedMotion ? 1 : 0);
    const translateY = useSharedValue(reducedMotion || currentMotion() === 'gentle' ? 0 : 8);
    React.useEffect(() => {
        if (reducedMotion) {
            opacity.value = 1;
            translateY.value = 0;
            return;
        }
        const delayMs = currentMotion() === 'gentle' ? 0 : (place - 1) * 60;
        opacity.value = withDelay(delayMs, withTiming(1, ENTRANCE));
        translateY.value = withDelay(delayMs, withTiming(0, ENTRANCE));
    }, [place, reducedMotion, opacity, translateY]);
    const animatedStyle = useAnimatedStyle(() => ({ opacity: opacity.value, transform: [{ translateY: translateY.value }] }));
    return <Animated.View style={[styles.slot, animatedStyle]}>{children}</Animated.View>;
}

function Pedestal({ place, height }: { place: 1 | 2 | 3; height: number }) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const metal = palette.metals[metalForPlace(place)];
    const id = svgId(React.useId(), 'ped');
    return (
        <View testID={`leaderboard-pedestal-${place}`} style={[styles.pedestal, { height, borderColor: metal.rim }]}>
            <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100" style={StyleSheet.absoluteFill as object}>
                <Defs>
                    <LinearGradient id={id} x1="0" y1="0" x2="1" y2="0">
                        <Stop offset="0" stopColor={metal.lo} />
                        <Stop offset="0.35" stopColor={metal.hi} />
                        <Stop offset="0.65" stopColor={metal.mid} />
                        <Stop offset="1" stopColor={metal.lo} />
                    </LinearGradient>
                </Defs>
                <Rect x="0" y="0" width="100" height="100" fill={`url(#${id})`} />
                {/* Brushed-metal grain + top bevel. */}
                {[20, 40, 60, 80].map((y) => <Rect key={y} x="0" y={y} width="100" height="0.6" fill={metal.hi} fillOpacity={0.25} />)}
                <Rect x="0" y="0" width="100" height="4" fill={metal.hi} fillOpacity={0.7} />
            </Svg>
            <Text style={[styles.pedestalNumber, { color: palette.dark ? palette.onChampagne : metal.rim }]}>{place}</Text>
        </View>
    );
}

/**
 * The top three on a sculpted stage: 2-1-3 order, bottom-aligned metal pedestals (112 / 80 /
 * 62px) on a hairline floor, a soft champagne wash behind the winner and a floating laurel crown
 * in 44px of headroom (omitted when the winner wears a custom frame so tall artwork never collides
 * with it). Tapping a slot focuses that member's profile. The parent remounts this
 * (keyed by board, period and department) so the entrance only plays when those change.
 */
export const Podium = React.memo(function Podium({ top, board, narrow, selectedId, onSelect, archetypeOf }: {
    top: RankedLeaderboardEntry[];
    board: LeaderboardBoardKey;
    narrow: boolean;
    selectedId: string | null;
    onSelect: (accountId: string) => void;
    archetypeOf?: (accountId: string) => string | null;
}) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const reducedMotion = [useReducedMotion(), currentMotion() === 'off'].includes(true);
    const washId = svgId(React.useId(), 'wash');
    const firstHonor = useMemberHonor(top[0]?.entry.accountId ?? null);
    if (top.length === 0) return null;
    const firstHasCustomFrame = firstHonor.communityConfig.honorsEnabled && isCustomAvatarFrameId(firstHonor.member?.equippedFrameId);
    const order = top.length < 3 ? top : [top[1], top[0], top[2]];
    const heights = narrow ? NARROW_PEDESTAL : PEDESTAL_HEIGHTS;
    return (
        <View testID="leaderboard-podium" style={[styles.stage, { paddingTop: CROWN_HEADROOM }]}>
            <Svg width="100%" height="100%" preserveAspectRatio="none" viewBox="0 0 100 100" style={StyleSheet.absoluteFill as object} pointerEvents="none">
                <Defs>
                    <RadialGradient id={washId} cx="50" cy="45" rx="34" ry="52" gradientUnits="userSpaceOnUse">
                        <Stop offset="0" stopColor={palette.stageWash} stopOpacity={palette.dark ? 0.55 : 0.9} />
                        <Stop offset="1" stopColor={palette.stageWash} stopOpacity={0} />
                    </RadialGradient>
                </Defs>
                <Ellipse cx="50" cy="45" rx="34" ry="52" fill={`url(#${washId})`} />
            </Svg>
            <View style={styles.row}>
                {order.map((row) => {
                    const { entry, rank, points } = row;
                    const place = Math.min(3, Math.max(1, top.indexOf(row) + 1)) as 1 | 2 | 3;
                    const first = place === 1;
                    const selected = selectedId === entry.accountId;
                    const metal = palette.metals[metalForPlace(place)];
                    const archetype = !narrow ? archetypeOf?.(entry.accountId) ?? null : null;
                    const avatarSize = first ? (narrow ? 52 : 64) : (narrow ? 40 : 48);
                    return (
                        <PodiumSlot key={entry.accountId} place={place} reducedMotion={reducedMotion}>
                            <Pressable
                                testID={`leaderboard-podium-${entry.accountId}`}
                                accessibilityRole="button"
                                accessibilityState={{ selected }}
                                accessibilityLabel={`#${rank} ${entry.displayName} · ${formatBoardValue(board, points)} · ${t('lmc.leaderboard.toggleDetails', { name: entry.displayName })}`}
                                onPress={() => onSelect(entry.accountId)}
                                style={({ pressed }) => [
                                    styles.figure,
                                    { borderRadius: 12, opacity: pressed ? 0.8 : 1 },
                                    selected && {
                                        backgroundColor: withAlpha(metal.rim, theme.dark ? 0.16 : 0.1),
                                        borderColor: withAlpha(metal.rim, theme.dark ? 0.72 : 0.65),
                                    },
                                ]}
                            >
                                {first && !firstHasCustomFrame ? (
                                    <View testID="leaderboard-podium-crown" style={styles.crown}>
                                        <Svg width={36} height={24} viewBox="0 0 36 24">
                                            <Path d="M3,20 L6,6 L13,13 L18,3 L23,13 L30,6 L33,20 Z" fill={metal.mid} stroke={metal.rim} strokeWidth={1.2} strokeLinejoin="round" />
                                            <Rect x="3" y="20" width="30" height="3" rx="1" fill={metal.lo} />
                                        </Svg>
                                    </View>
                                ) : null}
                                <View style={styles.avatarHalo}>
                                    <HonorMemberAvatar accountId={entry.accountId} name={entry.displayName} avatarUrl={entry.avatarUrl} level={entry.tier.level} size={avatarSize} testID={`leaderboard-podium-avatar-${entry.accountId}`} />
                                </View>
                                <Text numberOfLines={1} style={[styles.name, first && !narrow && styles.nameFirst, { color: theme.colors.text }]}>{entry.displayName}</Text>
                                {!narrow ? <HonorNameBadge accountId={entry.accountId} /> : null}
                                <View {...(Platform.OS === 'web' ? ({ title: leaderboardBoardGuide(board).tooltip } as object) : {})}>
                                    <Text numberOfLines={1} style={[styles.value, first && !narrow && styles.valueFirst, { color: first ? metal.ink : theme.colors.text }]}>
                                        {formatBoardValue(board, points)}
                                        {!narrow ? <Text style={[styles.unit, { color: theme.colors.textSecondary }]}>{` ${board === 'total' ? t('lmc.leaderboard.pointsUnit') : leaderboardBoardLabel(board)}`}</Text> : null}
                                    </Text>
                                </View>
                                {archetype ? (
                                    <Text numberOfLines={1} style={[styles.archetype, { color: palette.champagneInk, borderColor: palette.champagneBorder }]}>{archetype}</Text>
                                ) : null}
                            </Pressable>
                            <Pedestal place={place} height={heights[place]} />
                        </PodiumSlot>
                    );
                })}
            </View>
            <View style={[styles.floor, { backgroundColor: palette.stageFloor }]} />
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    stage: { position: 'relative', width: '100%', flexShrink: 0, overflow: 'hidden', borderRadius: 16 },
    row: { flexDirection: 'row', alignItems: 'flex-end', gap: 12, paddingHorizontal: 16 },
    slot: { flex: 1, minWidth: 0, alignItems: 'stretch' },
    figure: { alignItems: 'center', gap: 4, paddingTop: 6, paddingBottom: 10, paddingHorizontal: 4, borderWidth: 1, borderColor: 'transparent', position: 'relative', overflow: 'visible' },
    crown: { position: 'absolute', top: -26, alignSelf: 'center' },
    avatarHalo: { padding: 2, marginBottom: 4, overflow: 'visible' },
    name: { fontSize: 13, lineHeight: 18, maxWidth: '100%', textAlign: 'center', ...Typography.default('semiBold') },
    nameFirst: { fontSize: 15, lineHeight: 20 },
    value: { fontSize: 16, lineHeight: 22, fontVariant: ['tabular-nums'], textAlign: 'center', ...Typography.default('semiBold') },
    valueFirst: { fontSize: 22, lineHeight: 28 },
    unit: { fontSize: 11, lineHeight: 15, ...Typography.default() },
    archetype: { fontSize: 11, lineHeight: 15, paddingHorizontal: 8, paddingVertical: 2, borderRadius: 10, borderWidth: 1, overflow: 'hidden', ...Typography.default('semiBold') },
    pedestal: { borderTopLeftRadius: 8, borderTopRightRadius: 8, borderWidth: 1, borderBottomWidth: 0, overflow: 'hidden', alignItems: 'center', justifyContent: 'flex-start', paddingTop: 8 },
    pedestalNumber: { fontSize: 20, lineHeight: 24, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    floor: { height: 1, marginHorizontal: 8 },
}));
