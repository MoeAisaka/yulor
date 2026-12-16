import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { Typography } from '@/constants/Typography';
import type { MemberClusterAccess } from '@/sync/apiAccounts';
import { getCurrentLanguage } from '@/text';
import {
    CLUSTER_ACCESS_ENGINES,
    setClusterAccessEnabled,
    toggleClusterAccessEngine,
} from '@/utils/lmc/clusterAccess';
import { SHARED_ENGINE_LABELS } from '@/utils/lmc/machineEngineGrants';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { useSettingsTokens } from '../settings/settingsPrimitives';

/** Cluster pool access for one member (or the onboarding preset), above the per-device grants. */
export function ClusterAccessSection({
    value,
    onChange,
    disabled = false,
    testIDPrefix,
}: {
    value: MemberClusterAccess;
    onChange: (next: MemberClusterAccess) => void;
    disabled?: boolean;
    testIDPrefix: string;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const copy = getV290Copy(getCurrentLanguage()).access;

    return (
        <View
            testID={testIDPrefix}
            style={{
                gap: 8,
                paddingHorizontal: 10,
                paddingVertical: 10,
                borderRadius: tokens.radius.control,
                borderWidth: 1,
                borderColor: value.enabled ? tokens.tones.accent.border : tokens.border,
                backgroundColor: value.enabled ? tokens.tones.accent.bg : tokens.cardBg,
            }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <Ionicons name="git-merge-outline" size={15} color={tokens.accentInk} />
                <Text style={{ flex: 1, minWidth: 0, fontSize: 12.5, lineHeight: 17, color: theme.colors.text, ...Typography.default('semiBold') }}>
                    {copy.title}
                </Text>
                <Switch
                    testID={`${testIDPrefix}-toggle`}
                    value={value.enabled}
                    disabled={disabled}
                    accessibilityLabel={copy.title}
                    onValueChange={(enabled: boolean) => onChange(setClusterAccessEnabled(value, enabled))}
                />
            </View>
            <Text style={{ fontSize: 11.5, lineHeight: 17, color: theme.colors.textSecondary }}>
                {value.enabled ? copy.enabledSummary : copy.description}
            </Text>
            {value.enabled && (
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                    <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>{copy.engines}</Text>
                    {CLUSTER_ACCESS_ENGINES.map((engine) => {
                        const selected = value.engines.includes(engine);
                        const locked = disabled || (selected && value.engines.length <= 1);
                        return (
                            <Pressable
                                key={engine}
                                testID={`${testIDPrefix}-engine-${engine}`}
                                accessibilityRole="checkbox"
                                accessibilityLabel={SHARED_ENGINE_LABELS[engine]}
                                accessibilityState={{ checked: selected, disabled: locked }}
                                disabled={locked}
                                hitSlop={6}
                                onPress={() => onChange(toggleClusterAccessEngine(value, engine))}
                                style={{
                                    flexDirection: 'row',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    minHeight: 26,
                                    gap: 5,
                                    paddingHorizontal: 9,
                                    paddingVertical: 4,
                                    borderRadius: tokens.radius.pill,
                                    borderWidth: 1,
                                    borderColor: selected ? tokens.tones.accent.border : tokens.border,
                                    backgroundColor: selected ? tokens.tones.accent.bg : tokens.cardElevatedBg,
                                }}
                            >
                                <Ionicons
                                    name={selected ? 'checkmark-circle' : 'ellipse-outline'}
                                    size={12}
                                    color={selected ? tokens.accentInk : theme.colors.textSecondary}
                                />
                                <Text numberOfLines={1} style={{ fontSize: 11.5, lineHeight: 16, color: selected ? tokens.accentInk : theme.colors.textSecondary, ...Typography.default(selected ? 'semiBold' : 'regular') }}>
                                    {SHARED_ENGINE_LABELS[engine]}
                                </Text>
                            </Pressable>
                        );
                    })}
                </View>
            )}
        </View>
    );
}
