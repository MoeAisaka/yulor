import * as React from 'react';
import { View } from 'react-native';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { t } from '@/text';
import { clusterPoolLabel, DEFAULT_CLUSTER_POOL_ID, type ClusterPoolView } from '@/utils/lmc/clusterPools';
import { SettingsRowIcon, SettingsSegmentedControl, useSettingsTokens } from '../settings/settingsPrimitives';

/**
 * Which compute pool one cluster host serves. Shows what the server last returned;
 * the parent persists a change and refreshes the overview, so a failed save leaves
 * the selection where it was.
 */
export function ClusterMachinePoolRow({
    machineId,
    poolId,
    pools,
    saving,
    onChange,
}: {
    machineId: string;
    poolId: string;
    pools: readonly ClusterPoolView[];
    saving: boolean;
    onChange: (poolId: string) => void;
}) {
    const tokens = useSettingsTokens();
    const { theme } = tokens;
    const current = pools.some((pool) => pool.id === poolId) ? poolId : DEFAULT_CLUSTER_POOL_ID;
    return (
        <View
            testID={`cluster-pool-row-${machineId}`}
            style={{ paddingHorizontal: 16, paddingVertical: 12, gap: 8, borderBottomWidth: 1, borderBottomColor: tokens.divider }}
        >
            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <SettingsRowIcon name="layers-outline" tone={current === DEFAULT_CLUSTER_POOL_ID ? 'neutral' : 'accent'} size={15} />
                    <Text style={{ fontSize: 14, lineHeight: 20, color: theme.colors.text, ...Typography.default('semiBold'), fontWeight: '500' }}>
                        {t('orgAccess.pools.machinePool')}
                    </Text>
                </View>
                <SettingsSegmentedControl<string>
                    value={current}
                    options={pools.map((pool) => ({ value: pool.id, label: clusterPoolLabel(pool, t('orgAccess.pools.defaultPool')) }))}
                    onChange={(next) => { if (next !== current) onChange(next); }}
                    disabled={saving}
                    size="sm"
                    scrollable
                    testIDPrefix={`machine-cluster-pool-${machineId}`}
                />
            </View>
            <Text style={{ fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary, paddingLeft: 36 }}>
                {t('orgAccess.pools.machinePoolHint')}
            </Text>
        </View>
    );
}
