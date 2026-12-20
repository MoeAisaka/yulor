import * as React from 'react';
import { View } from 'react-native';
import type { LmcAccount } from '@/sync/apiAccounts';
import { t } from '@/text';
import { resolveClusterPoolLabel, type ClusterPoolView } from '@/utils/lmc/clusterPools';
import { PoolChip } from '@/components/usage/PoolBits';

/**
 * A member's compute pools at a glance: the primary one and "+N" for granted extras.
 * Administrators are unrestricted; co-administrators follow the member rules. Draws nothing
 * where the server reports no pool for the account.
 */
export function MemberPoolBadges({ member, pools, showUnrestricted = false }: {
    member: LmcAccount;
    pools: readonly ClusterPoolView[];
    /** Say "all pools" for an administrator instead of nothing. */
    showUnrestricted?: boolean;
}) {
    if (member.role === 'admin') {
        return showUnrestricted && pools.length > 0
            ? <View style={{ flexDirection: 'row' }}><PoolChip testID={`member-pool-${member.id}`} icon="layers-outline" label={t('orgAccess.multiPool.unrestricted')} /></View>
            : null;
    }
    if (!member.effectiveClusterPoolId || !member.effectivePolicy?.clusterAccess?.enabled) return null;
    const name = (id: string) => resolveClusterPoolLabel(pools, id, t('orgAccess.pools.defaultPool'));
    const primary = name(member.effectiveClusterPoolId);
    const extras = member.extraClusterPoolIds ?? [];
    return (
        <View
            accessible
            accessibilityLabel={[`${t('orgAccess.poolOverride.label')}: ${primary}`, extras.length > 0 ? `${t('orgAccess.multiPool.extraCount', { count: extras.length })}: ${extras.map(name).join(', ')}` : null].filter(Boolean).join(' · ')}
            style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 4, maxWidth: '100%' }}
        >
            <PoolChip testID={`member-pool-${member.id}`} icon="layers-outline" label={primary} />
            {extras.length > 0 ? <PoolChip testID={`member-extra-pools-${member.id}`} tone="accent" label={`+${extras.length}`} /> : null}
        </View>
    );
}
