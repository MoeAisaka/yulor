import React from 'react';
import { useRouter } from 'expo-router';
import { UsageDashboard } from '@/components/usage/UsageDashboard';
import { TeamUserAnalyticsSection } from '@/components/usage/TeamUserAnalyticsSection';
import { useUsageAnalytics } from '@/sync/useUsageAnalytics';
import { usageRange, type UsagePeriod } from '@/sync/usageAnalytics';
import { useAllMachines, useAllSessions } from '@/sync/storage';
import { getSessionName } from '@/utils/sessionUtils';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { useAccountQuota } from '@/sync/useAccountQuota';
import { useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { AccountQuotaCards } from '@/components/lmc/AccountQuotaCards';
import { usageSessionRoles } from '@/sync/usageSessionGroups';
import { aiTrafficOf } from '@/utils/lmc/aiTraffic';

export function UsageAnalyticsPanel({ onClose, renderQuota }: { onClose?: () => void; renderQuota?: (quota: ReturnType<typeof useAccountQuota>) => React.ReactNode } = {}) {
    const [period, setPeriod] = React.useState<UsagePeriod>('today');
    const [monthOffset, setMonthOffset] = React.useState(0);
    const data = useUsageAnalytics(period, period === 'month' ? monthOffset : 0);
    const sessions = useAllSessions(), machines = useAllMachines({ includeOffline: true });
    const roles = React.useMemo(() => usageSessionRoles(sessions), [sessions]);
    const currentAccount = useCurrentLmcAccount();
    const showQuota = currentAccount.showQuota;
    const quota = useAccountQuota({ enabled: showQuota });
    const router = useRouter();
    const teamRange = React.useMemo(
        () => usageRange(period, data.now, period === 'month' ? monthOffset : 0),
        [period, data.now, monthOffset],
    );
    return <UsageDashboard {...data} period={period} onPeriod={setPeriod} onRefresh={data.refresh}
        monthOffset={monthOffset} onMonth={setMonthOffset} quotaSnapshot={showQuota ? quota.snapshot : null}
        sessionNames={Object.fromEntries(sessions.map(s => [s.id, getSessionName(s)]))}
        sessionRoles={roles}
        machineNames={Object.fromEntries(machines.map(m => [m.id, machineDisplayName(m, m.id.slice(-6))]))}
        aiTraffic={showQuota ? machines.map(m => ({ id: m.id, name: machineDisplayName(m, m.id.slice(-6)), traffic: aiTrafficOf(m) })) : []}
        teamBreakdown={currentAccount.canViewTeamUsage ? <TeamUserAnalyticsSection range={teamRange} refreshTick={data.updatedAt ?? 0} /> : undefined}
        onSession={id => { onClose?.(); router.push(`/session/${id}`); }}
        quota={showQuota ? (renderQuota ? renderQuota(quota) : <AccountQuotaCards {...quota} columns="auto" onRefresh={quota.refresh} />) : undefined} />;
}
