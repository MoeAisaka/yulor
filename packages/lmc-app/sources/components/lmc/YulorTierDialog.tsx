import * as React from 'react';
import { ScrollView, View } from 'react-native';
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
import { YULOR_TIER_ICON, YULOR_TIER_TONE } from './yulorTierMeta';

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

    return (
        <UtilityDialog title={copy.dialogTitle} onClose={onClose} maxWidth={520} fitContent testID="yulor-tier-dialog">
            <ScrollView style={{ flexShrink: 1 }} contentContainerStyle={{ padding: 16, gap: 8 }}>
                {YULOR_TIER_ORDER.map((id, index) => {
                    const tier = copy.tiers[id];
                    const isCurrent = index === currentIndex;
                    const isNext = loaded && id === summary.nextTier;
                    const isUnlocked = index < currentIndex;
                    const tone = YULOR_TIER_TONE[id];
                    const stateLabel = !loaded
                        ? null
                        : isCurrent
                            ? copy.state.current
                            : isUnlocked
                                ? copy.state.unlocked
                                : isNext ? copy.state.next : copy.state.locked;
                    return (
                        <View
                            key={id}
                            testID={`yulor-tier-step-${id}`}
                            style={{
                                flexDirection: 'row',
                                gap: 11,
                                padding: 12,
                                borderRadius: tokens.radius.card,
                                borderWidth: 1,
                                borderColor: isCurrent ? tokens.tones.accent.border : tokens.border,
                                backgroundColor: isCurrent ? tokens.tones.accent.bg : tokens.cardBg,
                            }}
                        >
                            <SettingsRowIcon name={YULOR_TIER_ICON[id]} tone={isCurrent || isUnlocked ? tone : 'neutral'} />
                            <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                                    <Text style={{ fontSize: 14, color: theme.colors.text, ...Typography.default('semiBold') }}>
                                        {tier.title}
                                    </Text>
                                    {stateLabel && (
                                        <SettingsBadge
                                            label={stateLabel}
                                            tone={isCurrent ? tone : isUnlocked ? 'success' : isNext ? 'accent' : 'neutral'}
                                            icon={isUnlocked ? 'checkmark-outline' : undefined}
                                        />
                                    )}
                                </View>
                                <Text style={{ fontSize: 12, lineHeight: 17, color: theme.colors.textSecondary }}>
                                    {tier.summary}
                                </Text>
                                {tier.bullets.map((bullet) => (
                                    <View key={bullet} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
                                        <Ionicons
                                            name={isCurrent || isUnlocked ? 'checkmark-circle' : 'ellipse-outline'}
                                            size={12}
                                            color={isCurrent || isUnlocked ? tokens.tones.success.fg : theme.colors.textSecondary}
                                            style={{ marginTop: 3 }}
                                        />
                                        <Text style={{ flex: 1, fontSize: 12, lineHeight: 17, color: theme.colors.text }}>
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
                    style={({ pressed }) => ({
                        flexDirection: 'row',
                        alignItems: 'center',
                        justifyContent: 'center',
                        gap: 7,
                        minHeight: 44,
                        paddingHorizontal: 14,
                        paddingVertical: 10,
                        borderRadius: tokens.radius.control,
                        backgroundColor: tokens.accent,
                        opacity: pressed ? 0.8 : 1,
                    })}
                >
                    <Ionicons name={action === 'manage' ? 'options-outline' : 'arrow-up-circle-outline'} size={16} color="#FFFFFF" />
                    <Text style={{ flexShrink: 1, textAlign: 'center', fontSize: 13.5, lineHeight: 18, color: '#FFFFFF', ...Typography.default('semiBold') }}>
                        {copy.cta[action]}
                    </Text>
                </Pressable>
            </View>
        </UtilityDialog>
    );
}

export const openYulorTierDialog = () =>
    Modal.show({ component: YulorTierDialog, props: {}, blurBackdrop: true });
