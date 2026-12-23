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

const point = (angle: number, radius: number, cy: number) => {
    const rad = (angle * Math.PI) / 180;
    return `${Math.round((16 + radius * Math.cos(rad)) * 100) / 100} ${Math.round((cy + radius * Math.sin(rad)) * 100) / 100}`;
};
const ringPath = (steps: number, radius: (index: number) => number, cy: number, turn = 0) =>
    `M${Array.from({ length: steps }, (_, i) => point(turn + (360 * i) / steps, radius(i), cy)).join('L')}Z`;

export interface AxisMedalArt {
    /** Outline of the metal body. */
    body: string;
    /** Laurels or wings behind the body, drawn from 28px up. */
    behind?: string;
    /** `behind` is stroked branches, not filled plates. */
    behindStroke?: boolean;
    crown?: string;
    facets?: string;
    specular: string;
    /** Centre and radius of the axis-tinted face. */
    cy: number;
    face: number;
}

/** One heraldic shape per podium place, so the place reads without color. */
export const AXIS_MEDAL_ART: Record<number, AxisMedalArt> = {
    // Gold: a crowned rosette between laurels.
    1: {
        body: ringPath(24, (i) => (i % 2 ? 10.4 : 12), 18.5),
        behind: 'M5 10C1.5 15 2 23 7 28.5M3.6 14.5L1 13M2.8 19.5L0.4 19.5M4 24.5L1.6 26M27 10C30.5 15 30 23 25 28.5M28.4 14.5L31 13M29.2 19.5L31.6 19.5M28 24.5L30.4 26',
        behindStroke: true,
        crown: 'M9.5 8L8.5 1.5L12.5 4.5L16 0.5L19.5 4.5L23.5 1.5L22.5 8Z',
        specular: 'M7.5 14.5A9.5 9.5 0 0 1 13 9.6',
        cy: 18.5,
        face: 8,
    },
    // Silver: a faceted octagon on wings.
    2: {
        body: ringPath(8, () => 12, 16, 22.5),
        behind: 'M6 10L0 7.5L1.5 12L-0.5 13L2.5 16.5L1 18.5L6 20ZM26 10L32 7.5L30.5 12L32.5 13L29.5 16.5L31 18.5L26 20Z',
        facets: `${ringPath(8, () => 10, 16, 22.5)}M${point(22.5, 10, 16)}L${point(22.5, 12, 16)}M${point(112.5, 10, 16)}L${point(112.5, 12, 16)}M${point(202.5, 10, 16)}L${point(202.5, 12, 16)}M${point(292.5, 10, 16)}L${point(292.5, 12, 16)}`,
        specular: 'M6.8 12A10 10 0 0 1 12.4 6.6',
        cy: 16,
        face: 8,
    },
    // Bronze: a heraldic shield.
    3: {
        body: 'M16 1.5L28.5 5.5V15.5C28.5 23.5 22.5 28.5 16 30.8C9.5 28.5 3.5 23.5 3.5 15.5V5.5Z',
        facets: 'M16 4L26 7.2V15.5C26 21.8 21.4 26 16 28C10.6 26 6 21.8 6 15.5V7.2Z',
        specular: 'M6 12V7.6L12 5.6',
        cy: 15.5,
        face: 7.6,
    },
};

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
