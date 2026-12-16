import * as React from 'react';
import { Platform, ScrollView, View, type ViewStyle } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { Modal } from '@/modal';
import { getCurrentLanguage } from '@/text';
import { refreshYulorTier, useYulorTier } from '@/sync/useYulorTier';
import { YULOR_TIER_ORDER, type YulorTierUpgradeAction } from '@/utils/lmc/yulorTier';
import { getYulorTierCopy } from '@/utils/lmc/yulorTierCopy';
import {
    SettingsBadge,
    SettingsRowIcon,
    useSettingsTokens,
} from './settings/settingsPrimitives';
import { UtilityDialog } from './UtilityDialog';
import { uiDialog, uiStableGutter } from '@/components/ui/tokens';
import { YULOR_TIER_ICON } from './yulorTierMeta';
import {
    ctaSurfaceStyle,
    foilSurfaceStyle,
    inkSurfaceStyle,
    isTierSpotlight,
    prismProps,
    tierCtaVisual,
    tierFoil,
    tierStateInk,
    useTierPrismStyles,
    type TierStateKind,
} from './yulorTierVisuals';

const FOCUS_FOR_ACTION: Record<YulorTierUpgradeAction, 'ssh' | 'companion' | 'devices'> = {
    ssh: 'ssh',
    companion: 'companion',
    upgrade_companion: 'companion',
    manage: 'devices',
};

export function YulorTierDialog({ onClose }: { onClose?: () => void }) {
    const { theme } = useUnistyles();
    const tokens = useSettingsTokens();
    // Subscribe only: the forced read below is the one request this dialog makes.
    const { loaded, summary } = useYulorTier({ enabled: false });
    const copy = getYulorTierCopy(getCurrentLanguage());
    const currentIndex = loaded ? YULOR_TIER_ORDER.indexOf(summary.tier) : -1;

    // Opening the dialog is the moment the answer has to be current.
    React.useEffect(() => {
        void refreshYulorTier(true);
    }, []);

    // Until the bindings are read the button only manages: it promises no upgrade.
    const action: YulorTierUpgradeAction = loaded ? summary.primaryAction : 'manage';

    const openGuide = () => {
        onClose?.();
        // Loaded on demand: the guide shows the tier itself, so a static import would be circular.
        void import('./LanSshGuideDialog').then((m) => m.openLanSshGuide({ initialFocus: FOCUS_FOR_ACTION[action] }));
    };

    const scheme = tokens.dark ? 'dark' : 'light';
    const cta = tierCtaVisual(action, scheme);
    useTierPrismStyles();

    return (
        <UtilityDialog title={copy.dialogTitle} onClose={onClose} maxWidth={uiDialog.compactWidth} fitContent testID="yulor-tier-dialog">
            <ScrollView style={[{ flexShrink: 1 }, Platform.OS === 'web' && uiStableGutter]} contentContainerStyle={{ padding: 16, gap: 8 }}>
                {YULOR_TIER_ORDER.map((id, index) => {
                    const tier = copy.tiers[id];
                    const isCurrent = index === currentIndex;
                    const isNext = loaded && id === summary.nextTier;
                    const isUnlocked = index < currentIndex;
                    const state: TierStateKind = isCurrent ? 'current' : isUnlocked ? 'unlocked' : isNext ? 'next' : 'locked';
                    const stateLabel = !loaded ? null : copy.state[state];
                    const foil = tierFoil(id, scheme, id !== 'basic' && isTierSpotlight(state) && loaded);
                    const luminous = id !== 'basic';
                    const reached = isCurrent || isUnlocked;
                    const titleColor = foil.title ?? theme.colors.text;
                    const summaryColor = foil.summary ?? theme.colors.textSecondary;
                    const bulletColor = foil.bullet ?? theme.colors.text;
                    const stateInk = luminous ? tierStateInk(id as 'plus' | 'pro', state, scheme) : null;
                    // Basic stays calm: only its border strengthens when it is the current tier.
                    const surface = id === 'basic' && !isCurrent
                        ? { backgroundColor: tokens.cardBg, borderColor: tokens.border }
                        : foilSurfaceStyle(foil);
                    return (
                        <View
                            key={id}
                            testID={`yulor-tier-step-${id}`}
                            style={{
                                position: 'relative',
                                overflow: 'hidden',
                                flexDirection: 'row',
                                gap: 11,
                                padding: 13,
                                borderRadius: tokens.radius.card,
                                borderWidth: 1,
                                ...(surface as ViewStyle),
                                ...(Platform.OS === 'web' && luminous
                                    ? ({ transition: 'box-shadow 200ms ease, border-color 200ms ease' } as ViewStyle)
                                    : null),
                            }}
                        >
                            {Platform.OS === 'web' && foil.topRim ? (
                                <View
                                    pointerEvents="none"
                                    testID={`yulor-tier-rim-${id}`}
                                    style={{
                                        position: 'absolute',
                                        top: 0,
                                        left: 16,
                                        right: 16,
                                        height: 1,
                                        backgroundImage: foil.topRim,
                                    } as ViewStyle}
                                />
                            ) : null}
                            {luminous ? (
                                <View
                                    testID={`yulor-tier-icon-${id}`}
                                    style={{
                                        width: 28,
                                        height: 28,
                                        borderRadius: 8,
                                        borderWidth: 1,
                                        alignItems: 'center',
                                        justifyContent: 'center',
                                        flexShrink: 0,
                                        backgroundColor: foil.iconBg,
                                        borderColor: foil.iconBorder,
                                    }}
                                >
                                    <Ionicons name={YULOR_TIER_ICON[id]} size={16} color={foil.iconFg} />
                                </View>
                            ) : (
                                <SettingsRowIcon name={YULOR_TIER_ICON[id]} tone="neutral" />
                            )}
                            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                    <Text style={{ fontSize: 14, color: titleColor, ...Typography.default('semiBold') }}>
                                        {tier.title}
                                    </Text>
                                    {stateLabel && (stateInk ? (
                                        <View
                                            testID={`yulor-tier-state-${id}`}
                                            style={{
                                                flexDirection: 'row',
                                                alignItems: 'center',
                                                gap: 4,
                                                paddingHorizontal: 7,
                                                paddingVertical: 2,
                                                borderRadius: tokens.radius.pill,
                                                borderWidth: 1,
                                                flexShrink: 0,
                                                ...(inkSurfaceStyle(stateInk) as ViewStyle),
                                            }}
                                        >
                                            {isUnlocked && <Ionicons name="checkmark-outline" size={11} color={stateInk.fg} />}
                                            <Text numberOfLines={1} style={{ fontSize: 11, lineHeight: 15, color: stateInk.fg, ...Typography.default('semiBold') }}>
                                                {stateLabel}
                                            </Text>
                                        </View>
                                    ) : (
                                        <SettingsBadge
                                            label={stateLabel}
                                            tone={isCurrent ? 'neutral' : isUnlocked ? 'success' : isNext ? 'accent' : 'neutral'}
                                            icon={isUnlocked ? 'checkmark-outline' : undefined}
                                        />
                                    ))}
                                </View>
                                <Text style={{ fontSize: 12, lineHeight: 17, color: summaryColor }}>
                                    {tier.summary}
                                </Text>
                                {tier.bullets.map((bullet) => (
                                    <View key={bullet} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
                                        <Ionicons
                                            name={reached ? 'checkmark-circle' : 'ellipse-outline'}
                                            size={12}
                                            color={reached ? foil.ok : foil.pending}
                                            style={{ marginTop: 3 }}
                                        />
                                        <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: bulletColor }}>
                                            {bullet}
                                        </Text>
                                    </View>
                                ))}
                            </View>
                        </View>
                    );
                })}
            </ScrollView>
            {/* Outside the scroll area so the action stays reachable on short screens. */}
            <View style={{ padding: 16, paddingTop: 12, borderTopWidth: 1, borderTopColor: tokens.divider }}>
                {/* Not SettingsButton: translated labels must wrap on narrow screens, never clip. */}
                <Pressable
                    testID="yulor-tier-cta"
                    accessibilityRole="button"
                    accessibilityLabel={copy.cta[action]}
                    onPress={openGuide}
                    {...(cta ? prismProps(['sheen']) : {})}
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 7,
                        minHeight: 44,
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        borderRadius: tokens.radius.control,
                        borderWidth: 1,
                        ...((cta
                            ? ctaSurfaceStyle(cta)
                            : { backgroundColor: tokens.cardElevatedBg, borderColor: tokens.borderStrong }) as ViewStyle),
                        opacity: pressed ? 0.8 : 1,
                    })}
                >
                    <Ionicons
                        name={action === 'manage' ? 'options-outline' : 'arrow-up-circle-outline'}
                        size={16}
                        color={cta ? cta.ink : theme.colors.text}
                    />
                    <Text style={{ flexShrink: 1, textAlign: 'center', fontSize: 13.5, lineHeight: 18, color: cta ? cta.ink : theme.colors.text, ...Typography.default('semiBold') }}>
                        {copy.cta[action]}
                    </Text>
                </Pressable>
            </View>
        </UtilityDialog>
    );
}

export const openYulorTierDialog = () =>
    Modal.show({ component: YulorTierDialog, props: {}, blurBackdrop: true });
