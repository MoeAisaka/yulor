import * as React from 'react';
import { Platform, View } from 'react-native';
import Svg, { Circle, G, Line, Polygon, Text as SvgText } from 'react-native-svg';
import Animated, { Easing, useAnimatedProps, useReducedMotion, useSharedValue, withTiming } from 'react-native-reanimated';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from '@/components/lmc/lmcColors';
import { t } from '@/text';
import { LEADERBOARD_AXES, type LeaderboardAxesMap, type LeaderboardAxisKey } from '@/sync/apiLeaderboard';
import { leaderboardAxisColors, leaderboardAxisLabel, leaderboardBoardGuide } from './leaderboardTheme';
import { currentMotion } from '@/hooks/usePaneMotion';
import { motionDuration } from '@/sync/personalization';

const AnimatedPolygon = Animated.createAnimatedComponent(Polygon);
const RINGS = [0.25, 0.5, 0.75, 1];
/** Same 240ms emphasized curve as `uiMotion.layout`, as a Reanimated easing. */
const MORPH = { duration: 240, easing: Easing.bezier(0.16, 1, 0.3, 1) };

function scoresOf(axes: LeaderboardAxesMap | null | undefined): number[] {
    return LEADERBOARD_AXES.map((axis) => {
        const value = axes?.[axis]?.score;
        return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.min(100, value)) : 0;
    });
}

function pointFor(index: number, ratio: number, center: number, radius: number): [number, number] {
    const angle = (Math.PI * 2 * index) / LEADERBOARD_AXES.length - Math.PI / 2;
    return [center + Math.cos(angle) * radius * ratio, center + Math.sin(angle) * radius * ratio];
}

function polygonPoints(scores: readonly number[], center: number, radius: number): string {
    return scores.map((score, index) => pointFor(index, score / 100, center, radius).map((v) => v.toFixed(2)).join(',')).join(' ');
}

/**
 * Six-axis radar. The member's polygon morphs between members (off under reduced motion); a
 * dashed polygon can overlay the viewer's own shape. Tapping (or hovering on web) an axis label
 * shows its score and whole-team top N%.
 */
export const RadarChart = React.memo(function RadarChart({ axes, compareAxes, size = 260, accent, name, showLabels = true }: {
    axes: LeaderboardAxesMap | null | undefined;
    compareAxes?: LeaderboardAxesMap | null;
    size?: number;
    accent?: string;
    name: string;
    showLabels?: boolean;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const axisColors = leaderboardAxisColors(theme);
    const reducedMotion = [useReducedMotion(), currentMotion() === 'off'].includes(true);
    const [activeAxis, setActiveAxis] = React.useState<LeaderboardAxisKey | null>(null);
    const stroke = accent ?? colors.brandInk;
    const pad = showLabels ? 50 : 10;
    const center = size / 2;
    const radius = Math.max(10, center - pad);

    const target = React.useMemo(() => scoresOf(axes), [axes]);
    const from = useSharedValue<number[]>(target);
    const to = useSharedValue<number[]>(target);
    const progress = useSharedValue(1);
    React.useEffect(() => {
        const current = from.value.map((value, index) => value + (to.value[index] - value) * progress.value);
        from.value = current;
        to.value = target;
        if (reducedMotion) {
            progress.value = 1;
        } else {
            progress.value = 0;
            progress.value = withTiming(1, { ...MORPH, duration: motionDuration(currentMotion(), MORPH.duration) });
        }
    }, [target, reducedMotion, from, to, progress]);

    const animatedProps = useAnimatedProps(() => {
        const points: string[] = [];
        for (let i = 0; i < to.value.length; i += 1) {
            const score = from.value[i] + (to.value[i] - from.value[i]) * progress.value;
            const angle = (Math.PI * 2 * i) / to.value.length - Math.PI / 2;
            points.push(`${(center + Math.cos(angle) * radius * (score / 100)).toFixed(2)},${(center + Math.sin(angle) * radius * (score / 100)).toFixed(2)}`);
        }
        return { points: points.join(' ') };
    });

    const compare = compareAxes ? scoresOf(compareAxes) : null;
    const active = activeAxis ? axes?.[activeAxis] : null;

    return (
        <View
            testID="leaderboard-radar"
            accessibilityRole="image"
            accessibilityLabel={t('lmc.leaderboard.profileRadarLabel', { name })}
            style={{ width: size, maxWidth: '100%', alignSelf: 'center' }}
        >
            <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
                {RINGS.map((ring) => (
                    <Polygon
                        key={ring}
                        points={polygonPoints(LEADERBOARD_AXES.map(() => ring * 100), center, radius)}
                        fill="none"
                        stroke={theme.colors.divider}
                        strokeWidth={1}
                    />
                ))}
                {LEADERBOARD_AXES.map((axis, index) => {
                    const [x, y] = pointFor(index, 1, center, radius);
                    return <Line key={axis} x1={center} y1={center} x2={x} y2={y} stroke={theme.colors.divider} strokeWidth={1} />;
                })}
                {compare ? (
                    <Polygon
                        testID="leaderboard-radar-compare"
                        points={polygonPoints(compare, center, radius)}
                        fill="none"
                        stroke={theme.colors.textSecondary}
                        strokeWidth={1.5}
                        strokeDasharray="4 3"
                    />
                ) : null}
                {theme.dark ? (
                    <AnimatedPolygon key="glow-dark" animatedProps={animatedProps} fill="none" stroke={stroke} strokeOpacity={0.25} strokeWidth={5} />
                ) : null}
                <AnimatedPolygon
                    key={theme.dark ? 'poly-dark' : 'poly-light'}
                    animatedProps={animatedProps}
                    fill={stroke}
                    fillOpacity={theme.dark ? 0.18 : 0.12}
                    stroke={stroke}
                    strokeWidth={2}
                    strokeLinejoin="round"
                />
                {target.map((score, index) => {
                    if (score <= 0) return null;
                    const axis = LEADERBOARD_AXES[index];
                    const [x, y] = pointFor(index, score / 100, center, radius);
                    return <Circle key={axis} cx={x} cy={y} r={activeAxis === axis ? 4.5 : 3} fill={axisColors[axis].fill} />;
                })}
                {showLabels ? (
                    <G>
                        {LEADERBOARD_AXES.map((axis, index) => {
                            const [x, y] = pointFor(index, 1.28, center, radius);
                            return (
                                <SvgText
                                    key={axis}
                                    x={x}
                                    y={y + 4}
                                    fontSize={11}
                                    fontWeight="600"
                                    textAnchor="middle"
                                    fill={axisColors[axis].ink}
                                >
                                    {leaderboardAxisLabel(axis)}
                                </SvgText>
                            );
                        })}
                    </G>
                ) : null}
            </Svg>
            {showLabels ? LEADERBOARD_AXES.map((axis, index) => {
                const [x, y] = pointFor(index, 1.28, center, radius);
                return (
                    <Pressable
                        key={axis}
                        testID={`leaderboard-radar-axis-${axis}`}
                        interaction="none"
                        accessibilityRole="button"
                        accessibilityLabel={leaderboardAxisLabel(axis)}
                        onHoverIn={Platform.OS === 'web' ? () => setActiveAxis(axis) : undefined}
                        onHoverOut={Platform.OS === 'web' ? () => setActiveAxis(null) : undefined}
                        onPress={() => setActiveAxis((prev) => (prev === axis ? null : axis))}
                        style={[styles.hit, { left: x - 36, top: y - 14 }]}
                    />
                );
            }) : null}
            {activeAxis && active ? (() => {
                const guide = leaderboardBoardGuide(activeAxis);
                return (
                    <View testID="leaderboard-radar-tooltip" pointerEvents="none" style={[styles.tip, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
                        <Text style={[styles.tipTitle, { color: axisColors[activeAxis].ink }]}>
                            {leaderboardAxisLabel(activeAxis)}
                            {' · '}
                            {active.topPercent !== null
                                ? t('lmc.leaderboard.axisHint', { score: Math.round(active.score), top: active.topPercent })
                                : String(Math.round(active.score))}
                        </Text>
                        <Text style={[styles.tipDesc, { color: theme.colors.text }]}>{guide.summary}</Text>
                        <Text style={[styles.tipHint, { color: theme.colors.textSecondary }]}>{guide.tip}</Text>
                    </View>
                );
            })() : null}
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    hit: { position: 'absolute', width: 72, height: 28 },
    tip: {
        position: 'absolute',
        top: 4,
        left: 8,
        right: 8,
        paddingHorizontal: 10,
        paddingVertical: 7,
        borderRadius: 10,
        borderWidth: 1,
        gap: 2,
    },
    tipTitle: { fontSize: 11, lineHeight: 15, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
    tipDesc: { fontSize: 11, lineHeight: 15, ...Typography.default() },
    tipHint: { fontSize: 10, lineHeight: 14, ...Typography.default() },
}));
