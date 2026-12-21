import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { Switch } from '@/components/Switch';
import { Typography } from '@/constants/Typography';
import type { ClusterMultiPoolMode, MemberClusterAccess } from '@/sync/apiAccounts';
import { getCurrentLanguage, t } from '@/text';
import {
    CLUSTER_ACCESS_ENGINES,
    MAX_MEMBER_EXTRA_POOLS,
    setClusterAccessEnabled,
    setClusterAccessMultiPoolMode,
    setClusterAccessPool,
    toggleClusterAccessEngine,
    toggleClusterAccessExtraPool,
} from '@/utils/lmc/clusterAccess';
import { clusterPoolLabel, resolveClusterPoolLabel, type ClusterPoolView } from '@/utils/lmc/clusterPools';
import { SHARED_ENGINE_LABELS } from '@/utils/lmc/machineEngineGrants';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { SettingsSegmentedControl, useSettingsTokens } from '../settings/settingsPrimitives';

/** Segment value for "no override": the pool follows the member's department. */
const INHERIT_POOL = '__inherit__';
const INHERIT_MODE = 'inherit';

/** Cluster pool access for one member (or the onboarding preset), above the per-device grants. */
export function ClusterAccessSection({
    value,
    onChange,
    disabled = false,
    testIDPrefix,
    pools,
    resolvedPoolId,
    multiPool = false,
    clusterDefaultMode,
    note,
}: {
    value: MemberClusterAccess;
    onChange: (next: MemberClusterAccess) => void;
    disabled?: boolean;
    testIDPrefix: string;
    /** Pass the pool list to offer a member-level pool override; omit where it does not apply (presets, older servers). */
    pools?: readonly ClusterPoolView[];
    /** Pool the member gets without an override, shown while the choice is "inherit". */
    resolvedPoolId?: string | null;
    /** The server accepts extra pools; older ones reject the whole save. */
    multiPool?: boolean;
    /** What "follow cluster default" means today, where known. */
    clusterDefaultMode?: ClusterMultiPoolMode | null;
    /** One extra line about whose rules apply. */
    note?: string;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const copy = getV290Copy(getCurrentLanguage()).access;
    const defaultLabel = t('orgAccess.pools.defaultPool');
    const hint = { fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary };
    const heading = { ...hint, ...Typography.default('semiBold') };
    // An override whose pool was deleted no longer applies, so the inherited pool is the primary one.
    const primaryPoolId = value.poolId && pools?.some((pool) => pool.id === value.poolId) ? value.poolId : resolvedPoolId ?? null;
    const extras = (value.extraPoolIds ?? []).filter((id) => id !== primaryPoolId);
    const staleExtras = extras.filter((id) => !pools?.some((pool) => pool.id === id));
    const extraChoices = (pools ?? []).filter((pool) => pool.id !== primaryPoolId);
    const atLimit = extras.length >= MAX_MEMBER_EXTRA_POOLS;
    const modeLabel = (mode: ClusterMultiPoolMode) => t(mode === 'best_fit' ? 'orgAccess.multiPool.bestFit' : 'orgAccess.multiPool.primaryFirst');
    const effectiveMode = value.multiPoolMode ?? clusterDefaultMode ?? null;

    const extraChip = (id: string, label: string, stale: boolean) => {
        const selected = extras.includes(id);
        const locked = disabled || (!selected && atLimit);
        const palette = stale ? tokens.tones.warning : tokens.tones.accent;
        const ink = stale ? palette.fg : tokens.accentInk;
        return (
            <Pressable
                key={id}
                testID={`${testIDPrefix}-extra-pool-${id}`}
                accessibilityRole="checkbox"
                accessibilityLabel={label}
                accessibilityState={{ checked: selected, disabled: locked }}
                disabled={locked}
                hitSlop={6}
                onPress={() => onChange(toggleClusterAccessExtraPool(value, id, primaryPoolId))}
                style={({ pressed }) => ({
                    flexDirection: 'row',
                    alignItems: 'center',
                    maxWidth: '100%',
                    minHeight: 28,
                    gap: 5,
                    paddingHorizontal: 9,
                    paddingVertical: 4,
                    borderRadius: tokens.radius.control,
                    borderWidth: 1,
                    borderColor: selected ? palette.border : tokens.border,
                    backgroundColor: selected ? palette.bg : tokens.cardElevatedBg,
                    opacity: locked && !selected ? 0.5 : pressed ? 0.7 : 1,
                })}
            >
                <Ionicons
                    name={stale ? 'close-circle-outline' : selected ? 'checkbox' : 'square-outline'}
                    size={13}
                    color={selected ? ink : theme.colors.textSecondary}
                />
                {/* Constant weight: picking a chip never changes its width. */}
                <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: selected ? ink : theme.colors.text }}>{label}</Text>
            </Pressable>
        );
    };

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
                                <StableTabLabel
                                    label={SHARED_ENGINE_LABELS[engine]}
                                    active={selected}
                                    color={selected ? tokens.accentInk : theme.colors.textSecondary}
                                    style={{ fontSize: 11.5, lineHeight: 16 }}
                                />
                            </Pressable>
                        );
                    })}
                </View>
            )}
            {value.enabled && note ? <Text testID={`${testIDPrefix}-note`} style={hint}>{note}</Text> : null}
            {value.enabled && pools && pools.length > 0 && (
                <View testID={`${testIDPrefix}-pool`} style={{ gap: 6, paddingTop: 2 }}>
                    <Text style={heading}>
                        {t('orgAccess.poolOverride.label')}
                    </Text>
                    <SettingsSegmentedControl<string>
                        testIDPrefix={`${testIDPrefix}-pool`}
                        size="sm"
                        scrollable
                        value={value.poolId ?? INHERIT_POOL}
                        disabled={disabled}
                        onChange={(next) => onChange(setClusterAccessPool(value, next === INHERIT_POOL ? null : next, resolvedPoolId))}
                        options={[
                            { value: INHERIT_POOL, label: t('orgAccess.poolOverride.inherit') },
                            ...pools.map((pool) => ({ value: pool.id, label: clusterPoolLabel(pool, defaultLabel) })),
                            // A stored override whose pool was deleted stays visible until it is changed.
                            ...(value.poolId && !pools.some((pool) => pool.id === value.poolId) ? [{ value: value.poolId, label: value.poolId }] : []),
                        ]}
                    />
                    <Text style={hint}>
                        {!value.poolId && resolvedPoolId
                            ? `${t('orgAccess.poolOverride.resolved', { name: resolveClusterPoolLabel(pools, resolvedPoolId, defaultLabel) })} · ${t('orgAccess.poolOverride.hint')}`
                            : t('orgAccess.poolOverride.hint')}
                    </Text>
                </View>
            )}
            {value.enabled && multiPool && pools && pools.length > 0 && (
                <View testID={`${testIDPrefix}-extra-pools`} style={{ gap: 6, paddingTop: 2 }}>
                    <Text style={heading}>{t('orgAccess.multiPool.extraLabel')}</Text>
                    {extraChoices.length + staleExtras.length === 0 ? (
                        <Text style={hint}>{t('orgAccess.multiPool.extraEmpty')}</Text>
                    ) : (
                        <>
                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                {extraChoices.map((pool) => extraChip(pool.id, clusterPoolLabel(pool, defaultLabel), false))}
                                {/* A granted pool that was deleted stays visible until it is removed. */}
                                {staleExtras.map((id) => extraChip(id, t('orgAccess.multiPool.deleted', { name: id }), true))}
                            </View>
                            <Text style={hint}>
                                {atLimit ? t('orgAccess.multiPool.extraLimit', { max: MAX_MEMBER_EXTRA_POOLS }) : t('orgAccess.multiPool.extraHint')}
                            </Text>
                            {staleExtras.length > 0 ? (
                                <Text testID={`${testIDPrefix}-extra-stale`} style={{ ...hint, color: tokens.tones.warning.fg }}>{t('orgAccess.multiPool.staleHint')}</Text>
                            ) : null}
                        </>
                    )}
                </View>
            )}
            {value.enabled && multiPool && (extras.length > 0 || value.multiPoolMode) ? (
                <View testID={`${testIDPrefix}-mode`} style={{ gap: 6, paddingTop: 2 }}>
                    <Text style={heading}>{t('orgAccess.multiPool.modeLabel')}</Text>
                    <SettingsSegmentedControl<ClusterMultiPoolMode | typeof INHERIT_MODE>
                        testIDPrefix={`${testIDPrefix}-mode`}
                        size="sm"
                        scrollable
                        value={value.multiPoolMode ?? INHERIT_MODE}
                        disabled={disabled}
                        onChange={(next) => onChange(setClusterAccessMultiPoolMode(value, next === INHERIT_MODE ? null : next))}
                        options={[
                            { value: INHERIT_MODE, label: t('orgAccess.multiPool.inherit') },
                            { value: 'primary_first', label: modeLabel('primary_first') },
                            { value: 'best_fit', label: modeLabel('best_fit') },
                        ]}
                    />
                    {effectiveMode ? (
                        <Text style={hint}>
                            {[
                                value.multiPoolMode ? null : t('orgAccess.multiPool.currentDefault', { name: modeLabel(effectiveMode) }),
                                t(effectiveMode === 'best_fit' ? 'orgAccess.multiPool.bestFitHint' : 'orgAccess.multiPool.primaryFirstHint'),
                            ].filter(Boolean).join(' · ')}
                        </Text>
                    ) : null}
                </View>
            ) : null}
        </View>
    );
}
