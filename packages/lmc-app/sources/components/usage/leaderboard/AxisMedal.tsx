import * as React from 'react';
import { Image, Platform, View } from 'react-native';
import { StyleSheet, useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import type { LeaderboardMedal } from '@/sync/apiLeaderboard';
import { AXIS_BADGE_ASSETS } from '@/components/lmc/honors/honorIllustratedAssets';
import { AXIS_PIP_INK, leaderboardV3Palette, metalForPlace } from '@/utils/lmc/leaderboardV3Tokens';
import { leaderboardAxisLabel } from './leaderboardTheme';

/**
 * One axis podium place: the axis' enamel badge with its place on a gold, silver or bronze pip at
 * the lower right. Below 24px the pip keeps only its metal. Hover (web) or tap (native) shows
 * "Crystal purity · team #1".
 */
export const AxisMedal = React.memo(function AxisMedal({ medal, size = 18 }: { medal: LeaderboardMedal; size?: 18 | 28 | 36 }) {
    const { theme } = useUnistyles();
    const [open, setOpen] = React.useState(false);
    const palette = leaderboardV3Palette(theme);
    const metal = palette.metals[metalForPlace(medal.place)];
    const numbered = size >= 24;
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
                <Image source={AXIS_BADGE_ASSETS[medal.axis] as never} resizeMode="contain" accessibilityIgnoresInvertColors style={{ width: size, height: size }} />
                <View
                    pointerEvents="none"
                    testID={`leaderboard-medal-pip-${medal.axis}-${medal.place}`}
                    style={[
                        numbered ? styles.pip : styles.pipSmall,
                        { backgroundColor: metal.mid, borderColor: metal.rim },
                        Platform.OS === 'web' ? ({ backgroundImage: `linear-gradient(135deg, ${metal.hi}, ${metal.mid} 60%, ${metal.lo})` } as object) : null,
                    ]}
                >
                    {numbered ? <Text style={[styles.pipText, { color: AXIS_PIP_INK }]}>{`#${medal.place}`}</Text> : null}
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
    pip: { position: 'absolute', right: -5, bottom: -3, minWidth: 20, paddingHorizontal: 3, borderRadius: 7, borderWidth: 1, alignItems: 'center' },
    pipSmall: { position: 'absolute', right: -1, bottom: -1, width: 7, height: 7, borderRadius: 4, borderWidth: 1 },
    pipText: { fontSize: 11, lineHeight: 12, fontVariant: ['tabular-nums'], ...Typography.default('semiBold') },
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
