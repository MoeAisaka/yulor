import * as React from 'react';
import { View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { Typography } from '@/constants/Typography';
import { useAllMachines, useSharedMachines } from '@/sync/storage';
import type { Metadata } from '@/sync/storageTypes';
import { getCurrentLanguage } from '@/text';
import { resolveClusterSessionStatus } from '@/utils/lmc/clusterNewSession';
import { useReportTopNotice } from '@/components/lmc/topNoticeReport';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { getV290Copy } from '@/utils/lmc/v290Copy';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { canViewOperationalDetails } from '@/utils/lmc/technicalViewer';

/**
 * Names the cluster node a session runs on, with a quiet note after a recent move.
 * Only administrators and co-administrators see it; for members scheduling stays invisible.
 */
export function ClusterSessionPill({ metadata }: { metadata: Metadata | null | undefined }) {
    const { theme } = useUnistyles();
    const canSeeScheduling = canViewOperationalDetails(useCurrentLmcAccount());
    const machines = useAllMachines({ includeOffline: true });
    const sharedMachines = useSharedMachines({ includeOffline: true });

    const nameOf = (machineId: string): string | null => {
        const own = machines.find((m) => m.id === machineId);
        if (own) return machineDisplayName(own, machineId.slice(0, 8));
        const shared = sharedMachines.find((m) => m.id === machineId);
        return shared ? shared.displayName || shared.name : null;
    };
    const status = resolveClusterSessionStatus(
        metadata,
        { current: metadata?.machineId ? nameOf(metadata.machineId) : null, previous: nameOf },
        Date.now(),
    );
    useReportTopNotice(canSeeScheduling && Boolean(status));
    if (!canSeeScheduling || !status) return null;

    const copy = getV290Copy(getCurrentLanguage()).session;
    const hint = status.from ? copy.rebalancedFrom(status.from) : status.rebalanced ? copy.rebalanced : null;

    return (
        <View
            testID="session-cluster-pill"
            style={{
                flexDirection: 'row',
                alignItems: 'center',
                flexWrap: 'wrap',
                columnGap: 6,
                rowGap: 2,
                maxWidth: '100%',
                paddingHorizontal: 10,
                paddingVertical: 5,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: theme.colors.divider,
                backgroundColor: theme.colors.surfaceHigh,
            }}
        >
            <Ionicons name="git-merge-outline" size={12} color={theme.colors.textSecondary} />
            <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: theme.colors.text, ...Typography.default('semiBold') }}>
                {copy.node(status.node)}
            </Text>
            {hint && (
                <Text style={{ flexShrink: 1, fontSize: 12, lineHeight: 16, color: theme.colors.textSecondary }}>
                    {hint}
                </Text>
            )}
        </View>
    );
}
