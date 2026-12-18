import * as React from 'react';
import { Platform, View } from 'react-native';
import Svg, { Circle, Defs, LinearGradient, Path, Stop } from 'react-native-svg';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { LeaderboardMedal } from '@/sync/apiLeaderboard';
import { leaderboardV3Palette, metalForPlace } from '@/utils/lmc/leaderboardV3Tokens';
import { LEADERBOARD_AXIS_ICONS, leaderboardAxisColors, leaderboardAxisLabel } from './leaderboardTheme';

/**
 * Stamped-metal medallion for one axis podium place: gold / silver / bronze bevelled rim, a
 * dotted coin bezel, a deep axis-tinted disc, the embossed axis glyph and a top-left specular
 * arc. Hover (web) or tap (native) shows "Crystal purity · team #1".
 */
export const AxisMedal = React.memo(function AxisMedal({ medal, size = 18 }: { medal: LeaderboardMedal; size?: 18 | 28 | 36 }) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const rawId = React.useId();
    const gradId = `medal${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const palette = leaderboardV3Palette(theme);
    const metal = palette.metals[metalForPlace(medal.place)];
    const axisColor = leaderboardAxisColors(theme)[medal.axis];
    const label = t('lmc.leaderboard.medalTooltip', { axis: leaderboardAxisLabel(medal.axis), place: medal.place });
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
                style={{ width: size, height: size, borderRadius: size / 2, alignItems: 'center', justifyContent: 'center' }}
            >
                <Svg width={size} height={size} viewBox="0 0 32 32" style={StyleSheet.absoluteFill as object}>
                    <Defs>
                        <LinearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
                            <Stop offset="0" stopColor={metal.hi} />
                            <Stop offset="0.55" stopColor={metal.mid} />
                            <Stop offset="1" stopColor={metal.lo} />
                        </LinearGradient>
                    </Defs>
                    <Circle cx={16} cy={16} r={15} fill={`url(#${gradId})`} stroke={metal.rim} strokeWidth={1} />
                    {size >= 28 ? <Circle cx={16} cy={16} r={12.5} fill="none" stroke={metal.lo} strokeWidth={1} strokeDasharray="1 2" /> : null}
                    <Circle cx={16} cy={16} r={10.5} fill={theme.colors.surface} />
                    <Circle cx={16} cy={16} r={10.5} fill={axisColor.soft} stroke={metal.lo} strokeOpacity={0.6} strokeWidth={0.75} />
                    <Path d="M6.5,11 A11,11 0 0 1 14,4.6" fill="none" stroke={metal.hi} strokeOpacity={0.9} strokeWidth={1.4} strokeLinecap="round" />
                </Svg>
                <Ionicons name={LEADERBOARD_AXIS_ICONS[medal.axis]} size={Math.round(size * 0.42)} color={axisColor.ink} />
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
