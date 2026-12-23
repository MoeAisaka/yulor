import * as React from 'react';
import { Image, Platform, View, type StyleProp, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { getCurrentLanguage } from '@/text';
import { useYulorTier } from '@/sync/useYulorTier';
import { YULOR_TIER_ORDER, type YulorTierId, type YulorTierSummary, type YulorTierUpgradeAction } from '@/utils/lmc/yulorTier';
import { formatYulorTierStatus, getYulorTierCopy } from '@/utils/lmc/yulorTierCopy';
import { SettingsBadge, SettingsRowIcon, useSettingsTokens, type SettingsTone } from './settings/settingsPrimitives';
import { openYulorTierDialog } from './YulorTierDialog';
import { ChristmasAvatarFrame } from './ChristmasAvatarFrame';
import { NewYearAvatarFrame } from './NewYearAvatarFrame';
import { HolidayAvatarFrame } from './HolidayAvatarFrame';
import { isExtendedHolidaySkin } from './holidaySkinArt';
import { useSeasonalSkin, type SeasonalSkin } from '@/utils/lmc/seasonalSkin';
import { YULOR_TIER_ICON, YULOR_TIER_TONE } from './yulorTierMeta';
import { useCommunityFeatures, useOwnHonorFrame } from '@/sync/useMemberHonors';
import type { CustomAvatarFrameId } from '@/sync/apiHonors';
import { HonorAvatarFrame } from './honors/HonorAvatarFrame';
import {
    avatarRingSurfaceStyle,
    ctaSurfaceStyle,
    inkSurfaceStyle,
    prismProps,
    TIER_UPDATE_DOT,
    tierAvatarRingVisual,
    tierBadgeVisual,
    tierCardFoil,
    tierCtaVisual,
    tierTint,
    tierTrackVisual,
    trackSurfaceStyle,
    useTierPrismStyles,
} from './yulorTierVisuals';
export { YULOR_TIER_ICON, YULOR_TIER_TONE } from './yulorTierMeta';

const ACTION_TONE: Record<YulorTierUpgradeAction, SettingsTone> = {
    ssh: 'accent',
    companion: 'accent',
    upgrade_companion: 'warning',
    manage: 'neutral',
};

/** Ultra-compact hairline tier pill (kept for non-avatar surfaces such as welcome badges). */
export const YulorTierPill = React.memo(function YulorTierPill({ tier }: { tier?: YulorTierId }) {
    const tokens = useSettingsTokens();
    const store = useYulorTier({ enabled: tier === undefined });
    const resolved = tier ?? (store.loaded ? store.summary.tier : null);
    if (!resolved) return null;
    const copy = getYulorTierCopy(getCurrentLanguage());
    const palette = tierBadgeVisual(resolved, tokens.dark ? 'dark' : 'light');
    return (
        <View
            testID="yulor-tier-pill"
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                height: 20,
                paddingHorizontal: 7,
                borderRadius: tokens.radius.pill,
                borderWidth: 1,
                borderColor: palette.border,
                backgroundColor: palette.bg,
                ...(inkSurfaceStyle(palette) as ViewStyle),
                flexShrink: 0,
            }}
        >
            <Text
                numberOfLines={1}
                style={{
                    fontSize: 10.5,
                    lineHeight: 14,
                    letterSpacing: 0.4,
                    color: palette.fg,
                    ...Typography.default('semiBold'),
                }}
            >
                {copy.tiers[resolved].badge}
            </Text>
        </View>
    );
});

/**
 * Circular account avatar framed by a Gemini-inspired luminous ring for Plus/Pro tiers.
 * Basic/unloaded accounts render a clean unringed avatar with zero visual noise.
 */
export const TierAvatar = React.memo(function TierAvatar({
    size = 30,
    avatarUrl,
    fallbackInitial,
    fallbackBg,
    tier,
    hasCompanionUpdate = false,
    testID = 'tier-avatar',
    seasonalSkin = 'auto',
    customFrameId = 'auto',
}: {
    size?: number;
    avatarUrl?: string | null;
    fallbackInitial: string;
    fallbackBg: string;
    tier?: YulorTierId | null;
    hasCompanionUpdate?: boolean;
    testID?: string;
    /** `'auto'` follows the holiday calendar and the user's setting; pass a value to force or `null` to opt out. */
    seasonalSkin?: SeasonalSkin | null | 'auto';
    /** `'auto'` wears the signed-in member's equipped honor or shop frame; a forced holiday preview stays a preview. */
    customFrameId?: CustomAvatarFrameId | null | 'auto';
}) {
    const { theme } = useUnistyles();
    const autoSkin = useSeasonalSkin(seasonalSkin === 'auto');
    const followsOwnFrame = customFrameId === 'auto' && seasonalSkin === 'auto';
    const ownFrame = useOwnHonorFrame(followsOwnFrame);
    const community = useCommunityFeatures(followsOwnFrame);
    const honorFrame = customFrameId === 'auto' ? (followsOwnFrame ? ownFrame : null) : customFrameId;
    const effectiveAutoSkin = community.holidayFramesEnabled ? autoSkin : null;
    const skin = honorFrame ? null : seasonalSkin === 'auto' ? effectiveAutoSkin : seasonalSkin;
    const ring = tierAvatarRingVisual(tier, theme.dark ? 'dark' : 'light');
    const initialFontSize = Math.max(11, Math.round(size * 0.43));
    const innerAvatar = (
        <View
            style={{
                width: '100%',
                height: '100%',
                borderRadius: 999,
                overflow: 'hidden',
                alignItems: 'center',
                justifyContent: 'center',
                backgroundColor: fallbackBg,
            }}
        >
            {avatarUrl
                ? <Image source={{ uri: avatarUrl }} style={{ width: '100%', height: '100%' }} />
                : (
                    <Text style={{ fontSize: initialFontSize, color: '#fff', ...Typography.default('semiBold') }}>
                        {fallbackInitial}
                    </Text>
                )}
        </View>
    );

    const outerSize = size + 6;
    const seasonalFrame = honorFrame
        ? <HonorAvatarFrame frameId={honorFrame} outerSize={outerSize} testID={`${testID}-honor-frame`} />
        : skin === 'christmas'
        ? <ChristmasAvatarFrame outerSize={outerSize} ringed={Boolean(ring)} testID={`${testID}-xmas-frame`} />
        : skin === 'newyear'
            ? <NewYearAvatarFrame outerSize={outerSize} ringed={Boolean(ring)} testID={`${testID}-ny-frame`} />
            : isExtendedHolidaySkin(skin)
                ? <HolidayAvatarFrame skin={skin} outerSize={outerSize} ringed={Boolean(ring)} testID={`${testID}-${skin}-frame`} />
                : null;
    if (!ring) {
        return (
            <View
                testID={testID}
                style={{
                    width: outerSize,
                    height: outerSize,
                    borderRadius: outerSize / 2,
                    alignItems: 'center',
                    justifyContent: 'center',
                    flexShrink: 0,
                    position: 'relative',
                    overflow: 'visible',
                }}
            >
                <View
                    style={{
                        width: size,
                        height: size,
                        borderRadius: size / 2,
                        overflow: 'hidden',
                    }}
                >
                    {innerAvatar}
                </View>
                {seasonalFrame}
            </View>
        );
    }

    return (
        <View
            testID={testID}
            style={{
                width: outerSize,
                height: outerSize,
                borderRadius: outerSize / 2,
                flexShrink: 0,
                position: 'relative',
                overflow: 'visible',
            }}
        >
            <View
                testID={`${testID}-ring`}
                style={[
                    {
                        width: outerSize,
                        height: outerSize,
                        borderRadius: outerSize / 2,
                        padding: 2,
                        alignItems: 'center',
                        justifyContent: 'center',
                    },
                    avatarRingSurfaceStyle(ring) as ViewStyle,
                ]}
            >
                <View
                    style={{
                        width: '100%',
                        height: '100%',
                        borderRadius: 999,
                        padding: 1.5,
                        backgroundColor: theme.colors.surface,
                        alignItems: 'center',
                        justifyContent: 'center',
                    }}
                >
                    {innerAvatar}
                </View>
            </View>
            {seasonalFrame}
            {hasCompanionUpdate && (
                <View
                    testID={`${testID}-update-dot`}
                    style={{
                        position: 'absolute',
                        right: -1,
                        bottom: -1,
                        width: 8,
                        height: 8,
                        borderRadius: 4,
                        backgroundColor: TIER_UPDATE_DOT,
                        borderWidth: 1.5,
                        borderColor: theme.colors.surface,
                    }}
                />
            )}
        </View>
    );
});

/**
 * Restrained inline edition pill beside the sidebar/drawer `Yulor` wordmark.
 * Opens the tier progression & upgrade guide on click while harmonizing with the
 * active personalization accent and light/dark surfaces.
 */
export const YulorTierBrandBadge = React.memo(function YulorTierBrandBadge({
    onPress,
    tier,
    testID = 'sidebar-yulor-tier-badge',
}: {
    /** Lets a host (e.g., mobile drawer) close itself before opening the tier dialog. */
    onPress?: () => void;
    /** Optional explicit tier override for tests or previews. */
    tier?: YulorTierId;
    testID?: string;
}) {
    const tokens = useSettingsTokens();
    const store = useYulorTier({ enabled: tier === undefined });
    const resolved = tier ?? (store.loaded ? store.summary.tier : null);
    if (!resolved) return null;

    const copy = getYulorTierCopy(getCurrentLanguage());
    const scheme = tokens.dark ? 'dark' : 'light';
    const palette = tierBadgeVisual(resolved, scheme);
    const hasCompanionUpdate = tier === undefined && store.loaded && store.summary.outdatedCompanionCount > 0;
    const tierText = copy.tiers[resolved];
    const actionHint = tier === undefined && store.loaded ? copy.cta[store.summary.primaryAction] : copy.dialogTitle;
    const tooltipText = `${tierText.title} · ${actionHint}`;

    return (
        <Pressable
            testID={testID}
            interaction="control"
            accessibilityRole="button"
            accessibilityLabel={tooltipText}
            tooltip={tooltipText}
            tooltipPlacement="bottom"
            onPress={onPress ?? (() => openYulorTierDialog())}
            style={({ pressed }) => ({
                flexDirection: 'row',
                alignItems: 'center',
                gap: 4,
                height: 20,
                paddingHorizontal: 7,
                borderRadius: tokens.radius.pill,
                borderWidth: 1,
                borderColor: palette.border,
                backgroundColor: palette.bg,
                ...(inkSurfaceStyle(palette) as ViewStyle),
                flexShrink: 1,
                minWidth: 0,
                opacity: pressed ? 0.72 : 1,
                ...(Platform.OS === 'web'
                    ? ({
                        cursor: 'pointer',
                        transition: 'background-color 150ms ease, border-color 150ms ease, opacity 150ms ease',
                    } as ViewStyle)
                    : null),
            })}
        >
            {hasCompanionUpdate && (
                <View
                    testID="yulor-tier-update-dot"
                    style={{ width: 4.5, height: 4.5, borderRadius: 3, backgroundColor: TIER_UPDATE_DOT, flexShrink: 0 }}
                />
            )}
            <Text
                numberOfLines={1}
                style={{
                    fontSize: 10.5,
                    lineHeight: 14,
                    letterSpacing: 0.4,
                    color: palette.fg,
                    flexShrink: 1,
                    ...Typography.default('semiBold'),
                }}
            >
                {tierText.badge}
            </Text>
        </Pressable>
    );
});

/**
 * Tier summary with one action. The unknown state has the same two lines and
 * pill as a loaded one, so nothing around it moves when the tier arrives.
 */
export const YulorTierCard = React.memo(function YulorTierCard({
    onPress,
    style,
}: {
    /** Lets a host close its own popover first; defaults to opening the tier dialog. */
    onPress?: () => void;
    style?: StyleProp<ViewStyle>;
}) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const { loaded, summary } = useYulorTier();
    const copy = getYulorTierCopy(getCurrentLanguage());

    const tone: SettingsTone = loaded ? YULOR_TIER_TONE[summary.tier] : 'neutral';
    const title = loaded ? copy.tiers[summary.tier].title : copy.unknownTitle;
    const status = loaded ? formatYulorTierStatus(copy, summary) : copy.unknownStatus;
    const pillLabel = loaded ? copy.pill[summary.primaryAction] : copy.unknownPill;
    const pill = tokens.tones[loaded ? ACTION_TONE[summary.primaryAction] : 'neutral'];
    const scheme = tokens.dark ? 'dark' : 'light';
    const tint = loaded ? tierTint(summary.tier, scheme) : null;
    const foil = loaded ? tierCardFoil(summary.tier, scheme) : null;
    const cta = loaded && summary.primaryAction !== 'upgrade_companion' ? tierCtaVisual(summary.primaryAction, scheme) : null;
    useTierPrismStyles();

    return (
        <Pressable
            testID="yulor-tier-card"
            accessibilityRole="button"
            accessibilityLabel={`${title}, ${status}, ${pillLabel}`}
            onPress={onPress ?? (() => openYulorTierDialog())}
            style={[{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 10,
                paddingHorizontal: 12,
                paddingVertical: 10,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: foil?.border ?? tokens.border,
                backgroundColor: foil?.bg ?? tokens.cardBg,
                ...(Platform.OS === 'web' && foil?.gradient ? ({ backgroundImage: foil.gradient } as ViewStyle) : null),
            }, style]}
        >
            {tint && loaded ? (
                <View
                    style={{
                        width: 28,
                        height: 28,
                        borderRadius: 8,
                        borderWidth: 1,
                        alignItems: 'center',
                        justifyContent: 'center',
                        flexShrink: 0,
                        backgroundColor: tint.bg,
                        borderColor: tint.border,
                    }}
                >
                    <Ionicons name={YULOR_TIER_ICON[summary.tier]} size={16} color={tint.fg} />
                </View>
            ) : (
                <SettingsRowIcon name={loaded ? YULOR_TIER_ICON[summary.tier] : 'layers-outline'} tone={tone} />
            )}
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
                <Text
                    numberOfLines={1}
                    style={{
                        fontSize: 13,
                        lineHeight: 18,
                        color: tint ? tint.fg : tone === 'neutral' ? theme.colors.text : tokens.tones[tone].fg,
                        ...Typography.default('semiBold'),
                    }}
                >
                    {title}
                </Text>
                <Text numberOfLines={1} style={{ fontSize: 11.5, lineHeight: 15, color: theme.colors.textSecondary, ...Typography.default() }}>
                    {status}
                </Text>
            </View>
            <View
                testID="yulor-tier-card-pill"
                {...(cta ? prismProps(['sheen']) : {})}
                style={{
                    flexShrink: 0,
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: tokens.radius.pill,
                    borderWidth: 1,
                    borderColor: pill.border,
                    backgroundColor: pill.bg,
                    ...((cta ? ctaSurfaceStyle(cta) : null) as ViewStyle | null),
                }}
            >
                <Text numberOfLines={1} style={{ fontSize: 11.5, lineHeight: 15, color: cta ? cta.ink : pill.fg, ...Typography.default('semiBold') }}>
                    {pillLabel}
                </Text>
            </View>
        </Pressable>
    );
});

/**
 * Live three-step progression. The host passes the bindings it already holds so
 * the step lights up as soon as a bind or install answers.
 */
export const YulorTierSteps = React.memo(function YulorTierSteps({ summary }: { summary: YulorTierSummary | null }) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    const copy = getYulorTierCopy(getCurrentLanguage());
    const currentIndex = summary ? YULOR_TIER_ORDER.indexOf(summary.tier) : -1;
    const status = summary ? formatYulorTierStatus(copy, summary) : copy.unknownStatus;
    const scheme = tokens.dark ? 'dark' : 'light';

    return (
        <View
            testID="yulor-tier-steps"
            accessible
            accessibilityLabel={summary ? `${copy.tiers[summary.tier].title}, ${status}` : copy.unknownTitle}
            style={{ gap: 6 }}
        >
            <View style={{ flexDirection: 'row', gap: 6 }}>
                {YULOR_TIER_ORDER.map((id, index) => {
                    const reached = index <= currentIndex;
                    const current = index === currentIndex;
                    const tint = current ? tierTint(id, scheme) : null;
                    const palette = tint ?? tokens.tones[current ? YULOR_TIER_TONE[id] : 'neutral'];
                    return (
                        // Equal thirds: the steps keep their size as the current one moves.
                        <View key={id} style={{ flex: 1, minWidth: 0, gap: 4 }}>
                            <View
                                testID={`yulor-tier-track-${id}`}
                                style={{
                                    height: 3,
                                    borderRadius: 2,
                                    ...((reached ? trackSurfaceStyle(tierTrackVisual(id)) : { backgroundColor: tokens.borderStrong }) as ViewStyle),
                                }}
                            />
                            <View
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    gap: 4,
                                    paddingHorizontal: 4,
                                    paddingVertical: 3,
                                    borderRadius: tokens.radius.pill,
                                    borderWidth: 1,
                                    borderColor: current ? palette.border : 'transparent',
                                    backgroundColor: current ? palette.bg : 'transparent',
                                }}
                            >
                                <Ionicons
                                    name={reached ? 'checkmark-circle' : 'ellipse-outline'}
                                    size={11}
                                    color={reached ? tokens.tones.success.fg : theme.colors.textSecondary}
                                />
                                <Text
                                    numberOfLines={1}
                                    style={{
                                        flexShrink: 1,
                                        fontSize: 11.5,
                                        lineHeight: 15,
                                        color: current ? theme.colors.text : theme.colors.textSecondary,
                                        ...Typography.default(current ? 'semiBold' : 'regular'),
                                    }}
                                >
                                    {copy.tiers[id].badge}
                                </Text>
                            </View>
                        </View>
                    );
                })}
            </View>
            <Text numberOfLines={1} style={{ fontSize: 11.5, lineHeight: 15, color: theme.colors.textSecondary, ...Typography.default() }}>
                {status}
            </Text>
        </View>
    );
});
