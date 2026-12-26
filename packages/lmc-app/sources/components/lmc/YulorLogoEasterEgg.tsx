import * as React from 'react';
import { Platform, View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { lmcColors } from './lmcColors';
import { YulorLogo, type YulorLogoProps } from './YulorLogo';
import { ChristmasStarGlyph } from './christmasSkinArt';
import { NewYearStarGlyph } from './newYearSkinArt';
import { HolidayStarGlyph, isExtendedHolidaySkin } from './holidaySkinArt';
import { isChineseLanguage } from '@/text';
import {
    CHRISTMAS_SPARK_OFFSETS,
    christmasSkinColors,
    christmasSparkColor,
    holidaySkinColors,
    holidaySparkColor,
    NEW_YEAR_SPARK_OFFSETS,
    newYearSkinColors,
    newYearSparkColor,
    resolveSeasonalGreeting,
    useSeasonalSkin,
} from '@/utils/lmc/seasonalSkin';

const COMBO_RESET_MS = 2800;
const CELEBRATE_TARGET = 10;
const MAX_ACTIVE_BURSTS = 8;

export interface LogoEasterEggBurst {
    id: number;
    count: number;
    isThanks: boolean;
    driftX: number;
}

/** Above every card, badge, drawer edge and dialog of the page. */
const TOP_LAYER_Z = 99999;

/** The page's top layer; null on native, on the server and in a page that has no body yet. */
function topLayerHost(): HTMLElement | null {
    return Platform.OS === 'web' && typeof document !== 'undefined' ? document.body ?? null : null;
}

function portalToTopLayer(node: React.ReactElement, host: HTMLElement): React.ReactNode {
    const reactDom = require('react-dom') as typeof import('react-dom');
    return reactDom.createPortal(node, host);
}

const SPARK_OFFSETS: ReadonlyArray<{ x: number; y: number; scale: number }> = [
    { x: -16, y: -16, scale: 1 },
    { x: 18, y: -18, scale: 1.1 },
    { x: 24, y: 2, scale: 0.9 },
    { x: -18, y: 8, scale: 0.85 },
    { x: 6, y: -22, scale: 1.05 },
];

/**
 * Pure combo state reducer exported for deterministic unit testing.
 * Rapid clicks within the combo window increment continuously (1, 2, ...);
 * every 10th click (10, 20, 30, ...) triggers a celebratory "Thanks!" burst.
 */
export function nextLogoEasterEggCount(prevCount: number, elapsedMs: number): number {
    if (elapsedMs > COMBO_RESET_MS) {
        return 1;
    }
    return prevCount + 1;
}

/**
 * Hidden micro-interaction easter egg for the top-left Yulor logo:
 * - Zero persistent chrome, zero hover box, zero impact on navigation or keyboard focus.
 * - Clicking gives a springy wiggle + floating "👍 +N" pill.
 * - Reaching 10 clicks in a burst triggers a joyful bounce, subtle accent sparkles,
 *   and a "👍 +10 · Thanks!" floating badge.
 * - During the Christmas auto-skin (Dec 24–26) the Santa hat is mounted inside the boop
 *   wrapper so hat, pom-pom and squircle wobble as one, and the 10th click says
 *   "Merry Xmas!" with crimson / gold / frost sparkles instead.
 * - During the New Year's Day auto-skin (Dec 31 – Jan 2) the gala crown, its star tip and the two
 *   firework starlets ride the same wrapper, and the 10th click says "Happy {year}!" with
 *   champagne / gold / coral sparkles.
 * - The other 10 holidays work the same way with their own topper, emblem, localized greeting
 *   and three-color burst (see `holidaySkinArt.tsx`).
 */
export const YulorLogoEasterEgg = React.memo(function YulorLogoEasterEgg({
    size = 26,
    borderRadius = 8,
    accent,
    style,
    testID = 'yulor-logo-easter-egg',
    seasonalSkin,
}: YulorLogoProps) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const autoSkin = useSeasonalSkin(seasonalSkin === undefined);
    // `undefined` follows the calendar; an explicit value (incl. `null`) wins for previews and tests.
    const skin = seasonalSkin === undefined ? autoSkin : seasonalSkin;
    const isChristmas = skin === 'christmas';
    const xmas = isChristmas ? christmasSkinColors(Boolean(theme.dark)) : null;
    const ny = skin === 'newyear' ? newYearSkinColors(Boolean(theme.dark)) : null;
    const holidaySkin = isExtendedHolidaySkin(skin) ? skin : null;
    const holiday = holidaySkin ? holidaySkinColors(holidaySkin, Boolean(theme.dark)) : null;
    const festive = xmas
        ? {
            offsets: CHRISTMAS_SPARK_OFFSETS,
            spark: (idx: number) => christmasSparkColor(xmas, idx),
            pillBorder: xmas.pillBorder,
            pillText: xmas.pillText,
            glyph: <ChristmasStarGlyph size={10} colors={xmas} />,
            label: resolveSeasonalGreeting('christmas'),
        }
        : ny
            ? {
                offsets: NEW_YEAR_SPARK_OFFSETS,
                spark: (idx: number) => newYearSparkColor(ny, idx),
                pillBorder: ny.pillBorder,
                pillText: ny.pillText,
                glyph: <NewYearStarGlyph size={10} colors={ny} />,
                label: resolveSeasonalGreeting('newyear'),
            }
            : holidaySkin && holiday
                ? {
                    offsets: CHRISTMAS_SPARK_OFFSETS,
                    spark: (idx: number) => holidaySparkColor(holiday, idx),
                    pillBorder: holiday.pillBorder,
                    pillText: holiday.pillText,
                    glyph: <HolidayStarGlyph size={10} skin={holidaySkin} colors={holiday} />,
                    label: resolveSeasonalGreeting(holidaySkin, new Date(), isChineseLanguage()),
                }
                : null;
    const [boopState, setBoopState] = React.useState<'idle' | 'a' | 'b' | 'celebrate'>('idle');
    const [bursts, setBursts] = React.useState<LogoEasterEggBurst[]>([]);
    const [sparkKey, setSparkKey] = React.useState(0);

    // Where the logo stood at the press: what flies off it is drawn from there, in the page's top layer.
    const wrapperRef = React.useRef<View>(null);
    const [anchor, setAnchor] = React.useState<{ left: number; top: number } | null>(null);

    const countRef = React.useRef(0);
    const lastClickAtRef = React.useRef(0);
    const seqRef = React.useRef(0);
    const timersRef = React.useRef<ReturnType<typeof setTimeout>[]>([]);

    React.useEffect(() => {
        return () => {
            for (const timer of timersRef.current) {
                clearTimeout(timer);
            }
            timersRef.current = [];
        };
    }, []);

    const scheduleTimer = React.useCallback((fn: () => void, delayMs: number) => {
        const timer = setTimeout(() => {
            timersRef.current = timersRef.current.filter((t) => t !== timer);
            fn();
        }, delayMs);
        timersRef.current.push(timer);
    }, []);

    const handlePress = React.useCallback(() => {
        const wrapper = wrapperRef.current as unknown as HTMLElement | null;
        if (topLayerHost() && typeof wrapper?.getBoundingClientRect === 'function') {
            const { left, top } = wrapper.getBoundingClientRect();
            setAnchor((prev) => (prev?.left === left && prev.top === top ? prev : { left, top }));
        }
        const now = Date.now();
        const elapsed = lastClickAtRef.current > 0 ? now - lastClickAtRef.current : Number.POSITIVE_INFINITY;
        const nextCount = nextLogoEasterEggCount(countRef.current, elapsed);
        countRef.current = nextCount;
        lastClickAtRef.current = now;

        const isThanks = nextCount > 0 && nextCount % CELEBRATE_TARGET === 0;
        seqRef.current += 1;
        const burstId = seqRef.current;
        const driftX = isThanks ? 2 : ((burstId % 5) - 2) * 3;

        setBoopState((prev) => {
            if (isThanks) return 'celebrate';
            return prev === 'a' ? 'b' : 'a';
        });
        if (isThanks) {
            setSparkKey((k) => k + 1);
        }

        setBursts((prev) => [
            ...prev.slice(-(MAX_ACTIVE_BURSTS - 1)),
            { id: burstId, count: nextCount, isThanks, driftX },
        ]);

        scheduleTimer(() => {
            setBursts((prev) => prev.filter((item) => item.id !== burstId));
        }, isThanks ? 1750 : 980);

        scheduleTimer(() => {
            if (Date.now() - lastClickAtRef.current >= 420) {
                setBoopState('idle');
            }
        }, isThanks ? 620 : 440);
    }, [scheduleTimer]);

    // Unified opaque pill surface (pure white in light mode, solid surface in dark mode)
    // so both "👍 +N" and "Thanks!" stay crisp with zero bleed-through from "Yulor".
    const pillBg = theme.dark ? '#1C1E26' : '#FFFFFF';
    const pillBorder = theme.colors.divider;

    const flying = (
        <>
            {/* Subtle accent micro-sparkles strictly on the 10-click Thanks! milestone */}
            {Platform.OS === 'web' && sparkKey > 0 && bursts.some((b) => b.isThanks) && (
                <View
                    key={`sparks-${sparkKey}`}
                    pointerEvents="none"
                    style={{
                        position: 'absolute',
                        left: size / 2,
                        top: size / 2,
                        width: 0,
                        height: 0,
                        overflow: 'visible',
                        zIndex: 40,
                    }}
                >
                    {(festive ? festive.offsets : SPARK_OFFSETS).map((sp, idx) => (
                        <View
                            key={idx}
                            {...({
                                dataSet: { yulorEggSpark: 'true' },
                                style: {
                                    position: 'absolute',
                                    left: -2.5,
                                    top: -2.5,
                                    width: 5,
                                    height: 5,
                                    borderRadius: 2.5,
                                    backgroundColor: festive
                                        ? festive.spark(idx)
                                        : idx % 2 === 0 ? colors.brandInk : '#F59E0B',
                                    '--egg-tx': `${sp.x}px`,
                                    '--egg-ty': `${sp.y}px`,
                                    '--egg-sc': String(sp.scale),
                                } as any,
                            })}
                        />
                    ))}
                </View>
            )}

            {/* Floating micro-pills ("👍 +1" .. "👍 +10 · Thanks!") */}
            {bursts.length > 0 && (
                <View
                    pointerEvents="none"
                    style={{
                        position: 'absolute',
                        left: size + 6,
                        top: -2,
                        overflow: 'visible',
                        zIndex: 50,
                    }}
                >
                    {bursts.map((burst) => (
                        <View
                            key={burst.id}
                            testID={burst.isThanks ? 'yulor-logo-easter-thanks' : `yulor-logo-easter-burst-${burst.count}`}
                            {...(Platform.OS === 'web'
                                ? {
                                    dataSet: { yulorEggPill: burst.isThanks ? 'thanks' : 'step' },
                                    style: {
                                        position: 'absolute',
                                        left: burst.driftX,
                                        top: burst.isThanks ? -6 : 0,
                                        zIndex: burst.isThanks ? 2 : 1,
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        paddingHorizontal: burst.isThanks ? 9 : 7,
                                        paddingVertical: burst.isThanks ? 3.5 : 2.5,
                                        borderRadius: 999,
                                        borderWidth: 1,
                                        borderColor: burst.isThanks && festive ? festive.pillBorder : pillBorder,
                                        backgroundColor: pillBg,
                                        boxShadow: theme.dark
                                            ? '0 4px 12px rgba(0, 0, 0, 0.38)'
                                            : '0 4px 12px rgba(15, 23, 42, 0.12)',
                                        whiteSpace: 'nowrap',
                                    } as any,
                                }
                                : {
                                    style: {
                                        position: 'absolute',
                                        left: burst.driftX,
                                        top: burst.isThanks ? -6 : 0,
                                        zIndex: burst.isThanks ? 2 : 1,
                                        flexDirection: 'row',
                                        alignItems: 'center',
                                        gap: 4,
                                        paddingHorizontal: burst.isThanks ? 9 : 7,
                                        paddingVertical: burst.isThanks ? 3.5 : 2.5,
                                        borderRadius: 999,
                                        borderWidth: 1,
                                        borderColor: burst.isThanks && festive ? festive.pillBorder : pillBorder,
                                        backgroundColor: pillBg,
                                    },
                                })}
                        >
                            {burst.isThanks && festive ? (
                                <>
                                    {festive.glyph}
                                    <Text
                                        numberOfLines={1}
                                        style={{
                                            fontSize: 12,
                                            lineHeight: 14,
                                            color: festive.pillText,
                                            ...Typography.default('semiBold'),
                                        }}
                                    >
                                        {festive.label}
                                    </Text>
                                </>
                            ) : (
                                <Text
                                    numberOfLines={1}
                                    style={{
                                        fontSize: burst.isThanks ? 11.5 : 11,
                                        lineHeight: 14,
                                        color: burst.isThanks ? colors.brandInk : theme.colors.text,
                                        ...Typography.default('semiBold'),
                                    }}
                                >
                                    {burst.isThanks ? 'Thanks!' : `👍 +${burst.count}`}
                                </Text>
                            )}
                        </View>
                    ))}
                </View>
            )}
        </>
    );
    const host = topLayerHost();
    const effects = bursts.length === 0
        ? null
        : host && anchor
            ? portalToTopLayer(
                <View
                    testID="yulor-logo-easter-layer"
                    aria-hidden
                    pointerEvents="none"
                    style={{ position: 'fixed' as 'absolute', left: anchor.left, top: anchor.top, width: 0, height: 0, overflow: 'visible', zIndex: TOP_LAYER_Z }}
                >
                    {flying}
                </View>,
                host,
            )
            : flying;

    return (
        <View ref={wrapperRef} style={{ position: 'relative', overflow: 'visible', zIndex: 20 }}>
            <Pressable
                testID={testID}
                interaction="none"
                accessibilityRole="button"
                accessibilityLabel="Yulor"
                onPress={handlePress}
                hitSlop={4}
                style={{
                    borderRadius,
                    alignItems: 'center',
                    justifyContent: 'center',
                    ...(Platform.OS === 'web' ? ({ cursor: 'pointer', userSelect: 'none' } as any) : {}),
                }}
            >
                <View
                    {...(Platform.OS === 'web' && boopState !== 'idle'
                        ? { dataSet: { yulorLogoBoop: boopState } }
                        : {})}
                    style={{ borderRadius }}
                >
                    <YulorLogo size={size} borderRadius={borderRadius} accent={accent} style={style} seasonalSkin={skin} />
                </View>
            </Pressable>

            {effects}
        </View>
    );
});
