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
import { AXIS_MEDAL_ART, leaderboardV3Palette, metalForPlace } from '@/utils/lmc/leaderboardV3Tokens';
import { LEADERBOARD_AXIS_ICONS, leaderboardAxisColors, leaderboardAxisLabel } from './leaderboardTheme';

/**
 * Heraldic medal for one axis podium place: a crowned gold rosette for first, a winged silver
 * octagon for second and a bronze shield for third, each with a bevelled metal body, an
 * axis-tinted face, the axis glyph and a specular arc. Hover (web) or tap (native) shows
 * "Crystal purity · team #1".
 */
export const AxisMedal = React.memo(function AxisMedal({ medal, size = 18 }: { medal: LeaderboardMedal; size?: 18 | 28 | 36 }) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const rawId = React.useId();
    const gradId = `medal${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
    const palette = leaderboardV3Palette(theme);
    const metal = palette.metals[metalForPlace(medal.place)];
    const axisColor = leaderboardAxisColors(theme)[medal.axis];
    const art = AXIS_MEDAL_ART[medal.place] ?? AXIS_MEDAL_ART[3];
    const detailed = size >= 28;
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
                    {art.behind && detailed ? <Path d={art.behind} fill={art.behindStroke ? 'none' : `url(#${gradId})`} stroke={art.behindStroke ? metal.mid : metal.rim} strokeWidth={art.behindStroke ? 1.6 : 0.7} strokeLinecap="round" strokeLinejoin="round" /> : null}
                    <Path d={art.body} fill={`url(#${gradId})`} stroke={metal.rim} strokeWidth={1} strokeLinejoin="round" />
                    {art.crown ? <Path d={art.crown} fill={metal.hi} stroke={metal.rim} strokeWidth={0.8} strokeLinejoin="round" /> : null}
                    {detailed && art.facets ? <Path d={art.facets} fill="none" stroke={metal.hi} strokeOpacity={0.75} strokeWidth={0.7} /> : null}
                    <Circle cx={16} cy={art.cy} r={art.face} fill={theme.colors.surface} />
                    <Circle cx={16} cy={art.cy} r={art.face} fill={axisColor.soft} stroke={metal.lo} strokeOpacity={0.6} strokeWidth={0.75} />
                    <Path d={art.specular} fill="none" stroke={metal.hi} strokeOpacity={0.9} strokeWidth={1.4} strokeLinecap="round" />
                </Svg>
                <View style={{ marginTop: Math.round(((art.cy - 16) / 16) * size) }}>
                    <Ionicons name={LEADERBOARD_AXIS_ICONS[medal.axis]} size={Math.round(size * (art.face / 26))} color={axisColor.ink} />
                </View>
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
