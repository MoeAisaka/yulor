import * as React from 'react';
import { View } from 'react-native';
import Svg, { Circle, Defs, G, LinearGradient, Path, Polygon, Stop } from 'react-native-svg';
import { useUnistyles } from 'react-native-unistyles';
import { crestForLevel, leaderboardV3Palette } from '@/utils/lmc/leaderboardV3Tokens';

/** SVG-safe id from React.useId (which contains colons). */
function useSvgId(prefix: string): string {
    const raw = React.useId();
    return `${prefix}${raw.replace(/[^a-zA-Z0-9_-]/g, '')}`;
}

const SHIELD = 'M8,6 L56,6 L56,34 Q56,52 32,62 Q8,52 8,34 Z';
const SHIELD_INNER = 'M14,12 L50,12 L50,33 Q50,47 32,55 Q14,47 14,33 Z';

/**
 * One of five multi-layer tier crests on a 64×64 grid:
 * LV.1 slate chevron shield · LV.2 bronze compass crest · LV.3 titanium winged shield ·
 * LV.4 champagne-gold laurel crest · LV.5 prismatic diamond-gold crest.
 * Gradient ids are scoped per instance so several crests never collide.
 */
export const TierCrest = React.memo(function TierCrest({ level, size = 40, dimmed = false, testID }: {
    level: number;
    size?: number;
    dimmed?: boolean;
    testID?: string;
}) {
    const { theme } = useUnistyles();
    const palette = leaderboardV3Palette(theme);
    const lv = Math.max(1, Math.min(5, Math.round(Number.isFinite(level) ? level : 1)));
    const crest = crestForLevel(palette, lv);
    const bodyId = useSvgId('crestBody');
    const prismId = useSvgId('crestPrism');
    const body = `url(#${bodyId})`;
    return (
        <View
            testID={testID ?? `leaderboard-crest-${lv}`}
            accessibilityRole="image"
            accessibilityLabel={`LV.${lv}`}
            style={{ width: size, height: size, opacity: dimmed ? 0.45 : 1 }}
        >
            <Svg width={size} height={size} viewBox="0 0 64 64">
                <Defs>
                    <LinearGradient id={bodyId} x1="0" y1="0" x2="0" y2="1">
                        <Stop offset="0" stopColor={crest.hi} />
                        <Stop offset="1" stopColor={crest.lo} />
                    </LinearGradient>
                    <LinearGradient id={prismId} x1="0" y1="0" x2="1" y2="1">
                        <Stop offset="0" stopColor={palette.prism[0]} />
                        <Stop offset="0.5" stopColor={palette.prism[1]} />
                        <Stop offset="1" stopColor={palette.prism[2]} />
                    </LinearGradient>
                </Defs>
                {lv === 3 ? (
                    <G>
                        <Path d="M10,22 Q0,20 2,10 Q8,18 14,16 Z" fill={crest.accent} stroke={crest.rim} strokeWidth={1} />
                        <Path d="M54,22 Q64,20 62,10 Q56,18 50,16 Z" fill={crest.accent} stroke={crest.rim} strokeWidth={1} />
                    </G>
                ) : null}
                {lv === 4 || lv === 5 ? (
                    <G>
                        <Path d="M10,50 Q2,36 8,18" fill="none" stroke={crest.accent} strokeWidth={2} strokeLinecap="round" />
                        <Path d="M54,50 Q62,36 56,18" fill="none" stroke={crest.accent} strokeWidth={2} strokeLinecap="round" />
                        {[22, 30, 38, 46].map((y) => (
                            <G key={y}>
                                <Path d={`M${y < 30 ? 7 : 6},${y} q-4,-3 -2,-7 q4,2 2,7 Z`} fill={crest.accent} />
                                <Path d={`M${y < 30 ? 57 : 58},${y} q4,-3 2,-7 q-4,2 -2,7 Z`} fill={crest.accent} />
                            </G>
                        ))}
                    </G>
                ) : null}
                <Path d={SHIELD} fill={body} stroke={crest.rim} strokeWidth={2.5} strokeLinejoin="round" />
                <Path d={SHIELD_INNER} fill="none" stroke={crest.emblem} strokeOpacity={0.35} strokeWidth={1} />
                {/* Specular top-left arc. */}
                <Path d="M12,10 Q22,8 30,9" fill="none" stroke={palette.dark ? crest.hi : palette.metals.silver.hi} strokeOpacity={0.8} strokeWidth={1.5} strokeLinecap="round" />
                {lv === 1 ? (
                    <G>
                        <Path d="M20,26 L32,36 L44,26" fill="none" stroke={crest.emblem} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
                        <Path d="M20,36 L32,46 L44,36" fill="none" stroke={crest.emblem} strokeOpacity={0.6} strokeWidth={3} strokeLinecap="round" strokeLinejoin="round" />
                    </G>
                ) : null}
                {lv === 2 ? (
                    <G>
                        <Circle cx={32} cy={32} r={11} fill="none" stroke={crest.emblem} strokeWidth={1.5} />
                        <Polygon points="32,20 35,32 32,44 29,32" fill={crest.emblem} />
                        <Polygon points="20,32 32,29 44,32 32,35" fill={crest.emblem} fillOpacity={0.55} />
                    </G>
                ) : null}
                {lv === 3 ? (
                    <G>
                        <Path d="M22,26 L32,20 L42,26 L42,36 L32,44 L22,36 Z" fill="none" stroke={crest.emblem} strokeWidth={2} strokeLinejoin="round" />
                        <Circle cx={32} cy={32} r={3.5} fill={crest.emblem} />
                    </G>
                ) : null}
                {lv === 4 ? (
                    <G>
                        <Polygon points="32,18 35.5,27 45,27 37.5,33 40.5,43 32,37 23.5,43 26.5,33 19,27 28.5,27" fill={crest.emblem} />
                    </G>
                ) : null}
                {lv === 5 ? (
                    <G>
                        <Polygon points="32,16 44,28 32,48 20,28" fill={`url(#${prismId})`} stroke={crest.rim} strokeWidth={1.5} strokeLinejoin="round" />
                        <Path d="M20,28 L44,28 M32,16 L28,28 L32,48 L36,28 Z" fill="none" stroke={crest.emblem} strokeOpacity={0.45} strokeWidth={1} />
                    </G>
                ) : null}
            </Svg>
        </View>
    );
});
