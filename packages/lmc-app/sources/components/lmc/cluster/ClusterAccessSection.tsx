import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { Switch } from '@/components/Switch';
import { Typography } from '@/constants/Typography';
import type { MemberClusterAccess } from '@/sync/apiAccounts';
import { getCurrentLanguage, t } from '@/text';
import {
    CLUSTER_ACCESS_ENGINES,
    setClusterAccessEnabled,
    setClusterAccessPool,
    toggleClusterAccessEngine,
} from '@/utils/lmc/clusterAccess';
import { clusterPoolLabel, resolveClusterPoolLabel, type ClusterPoolView } from '@/utils/lmc/clusterPools';
import { SHARED_ENGINE_LABELS } from '@/utils/lmc/machineEngineGrants';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { SettingsSegmentedControl, useSettingsTokens } from '../settings/settingsPrimitives';

/** Segment value for "no override": the pool follows the member's department. */
const INHERIT_POOL = '__inherit__';

/** Cluster pool access for one member (or the onboarding preset), above the per-device grants. */
export function ClusterAccessSection({
    value,
    onChange,
    disabled = false,
    testIDPrefix,
    pools,
    resolvedPoolId,
}: {
    value: MemberClusterAccess;
    onChange: (next: MemberClusterAccess) => void;
    disabled?: boolean;
    testIDPrefix: string;
    /** Pass the pool list to offer a member-level pool override; omit where it does not apply (presets, older servers). */
    pools?: readonly ClusterPoolView[];
    /** Pool the member resolves to right now, shown while the choice is "inherit". */
    resolvedPoolId?: string | null;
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
            {value.enabled && pools && pools.length > 0 && (
                <View testID={`${testIDPrefix}-pool`} style={{ gap: 6, paddingTop: 2 }}>
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, ...Typography.default('semiBold') }}>
                        {t('orgAccess.poolOverride.label')}
                    </Text>
                    <SettingsSegmentedControl<string>
                        testIDPrefix={`${testIDPrefix}-pool`}
                        size="sm"
                        scrollable
                        value={value.poolId ?? INHERIT_POOL}
                        disabled={disabled}
                        onChange={(next) => onChange(setClusterAccessPool(value, next === INHERIT_POOL ? null : next))}
                        options={[
                            { value: INHERIT_POOL, label: t('orgAccess.poolOverride.inherit') },
                            ...pools.map((pool) => ({ value: pool.id, label: clusterPoolLabel(pool, t('orgAccess.pools.defaultPool')) })),
                            // A stored override whose pool was deleted stays visible until it is changed.
                            ...(value.poolId && !pools.some((pool) => pool.id === value.poolId) ? [{ value: value.poolId, label: value.poolId }] : []),
                        ]}
                    />
                    <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                        {!value.poolId && resolvedPoolId
                            ? `${t('orgAccess.poolOverride.resolved', { name: resolveClusterPoolLabel(pools, resolvedPoolId, t('orgAccess.pools.defaultPool')) })} · ${t('orgAccess.poolOverride.hint')}`
                            : t('orgAccess.poolOverride.hint')}
                    </Text>
                </View>
            )}
        </View>
    );
}
