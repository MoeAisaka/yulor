import * as React from 'react';
import { Platform, View } from 'react-native';
import Svg, { Polygon } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { LeaderboardMedal } from '@/sync/apiLeaderboard';
import { LEADERBOARD_AXIS_ICONS, leaderboardAxisColors, leaderboardAxisLabel, leaderboardMedalColors } from './leaderboardTheme';

function hexPoints(size: number, inset: number): string {
    const c = size / 2;
    const r = c - inset;
    const points: string[] = [];
    for (let i = 0; i < 6; i += 1) {
        const angle = (Math.PI / 3) * i - Math.PI / 2;
        points.push(`${(c + r * Math.cos(angle)).toFixed(2)},${(c + r * Math.sin(angle)).toFixed(2)}`);
    }
    return points.join(' ');
}

/**
 * Hexagonal top-three medal for one axis: axis-tinted inner fill and glyph, gold / silver /
 * bronze rim, and in dark mode a faint wide rim under the real one instead of an SVG filter.
 * Hover (web) or tap (native) shows "Crystal purity · team #1".
 */
export const AxisMedal = React.memo(function AxisMedal({ medal, size = 18 }: { medal: LeaderboardMedal; size?: 18 | 28 }) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const axisColor = leaderboardAxisColors(theme)[medal.axis];
    const rim = leaderboardMedalColors(theme)[medal.place];
    const label = t('lmc.leaderboard.medalTooltip', { axis: leaderboardAxisLabel(medal.axis), place: medal.place });
    const strokeWidth = size >= 28 ? 2 : 1.5;
    return (
        <View style={styles.wrap}>
            <Pressable
                testID={`leaderboard-medal-${medal.axis}-${medal.place}`}
                interaction="none"
                accessibilityRole="image"
                accessibilityLabel={label}
                hitSlop={size < 24 ? 6 : 2}
                onHoverIn={Platform.OS === 'web' ? () => setOpen(true) : undefined}
                onHoverOut={Platform.OS === 'web' ? () => setOpen(false) : undefined}
                onPress={(event) => {
                    event?.stopPropagation?.();
                    setOpen((prev) => !prev);
                }}
                style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}
            >
                <Svg width={size} height={size} style={StyleSheet.absoluteFill as object}>
                    {axisColor.glow ? (
                        <Polygon points={hexPoints(size, 2)} fill="none" stroke={rim} strokeOpacity={0.25} strokeWidth={4} />
                    ) : null}
                    <Polygon points={hexPoints(size, strokeWidth)} fill={axisColor.soft} stroke={rim} strokeWidth={strokeWidth} strokeLinejoin="round" />
                </Svg>
                <Ionicons name={LEADERBOARD_AXIS_ICONS[medal.axis]} size={Math.round(size * 0.52)} color={axisColor.ink} />
            </Pressable>
            {open ? (
                <View pointerEvents="none" style={[styles.tip, { backgroundColor: theme.colors.surface, borderColor: theme.colors.divider }]}>
                    <Text numberOfLines={1} style={[styles.tipText, { color: theme.colors.text }]}>{label}</Text>
                </View>
            ) : null}
        </View>
    );
});

const styles = StyleSheet.create(() => ({
    wrap: { position: 'relative' },
    tip: {
        position: 'absolute',
        bottom: '100%',
        left: -40,
        marginBottom: 4,
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
        borderWidth: 1,
        zIndex: 20,
        minWidth: 120,
    },
    tipText: { fontSize: 11, lineHeight: 15, textAlign: 'center', ...Typography.default('semiBold') },
}));
