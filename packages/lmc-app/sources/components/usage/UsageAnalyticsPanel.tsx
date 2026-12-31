import React from 'react';
import { Platform } from 'react-native';
import { useRouter } from 'expo-router';
import { UsageDashboard, type UsageDashboardTab } from '@/components/usage/UsageDashboard';
import { TeamUserAnalyticsSection } from '@/components/usage/TeamUserAnalyticsSection';
import { ComputePoolsLivePanel } from '@/components/usage/ComputePoolsLivePanel';
import { useClusterOverview } from '@/hooks/useClusterOverview';
import { buildMachinePoolMap } from '@/utils/lmc/computePoolLive';
import { recordsOfIdentity, useTeamBreakdown } from '@/components/usage/useTeamBreakdown';
import { useMachineDispatch } from '@/components/usage/MachineDispatchSection';
import { useUsageAnalytics, type UsageQueryScope } from '@/sync/useUsageAnalytics';
import { fetchUsageOverviewMetrics, type UsageOverviewMetricsResponse } from '@/sync/apiUsage';
import { usageRange, type UsagePeriod } from '@/sync/usageAnalytics';
import { useAllMachines, useAllSessions, useSetting } from '@/sync/storage';
import { sync } from '@/sync/sync';
import { getSessionName } from '@/utils/sessionUtils';
import { machineDisplayName } from '@/utils/lmc/deviceEngineGroups';
import { useAccountQuota } from '@/sync/useAccountQuota';
import { useAdminSharingOverview, useCurrentLmcAccount } from '@/sync/adminSharingOverview';
import { AccountQuotaCards } from '@/components/lmc/AccountQuotaCards';
import { usageSessionRoles } from '@/sync/usageSessionGroups';
import { aiTrafficOf } from '@/utils/lmc/aiTraffic';
import { t } from '@/text';
import type { IdentityFilter } from '@/utils/lmc/accountIdentity';
import { readIdentityBreakdown } from '@/utils/lmc/identityBreakdown';

const USAGE_SCOPE_STORAGE_KEY = 'lmc:usage-view-scope:v1';

function readInitialUsageScope(): UsageQueryScope {
    if (Platform.OS === 'web' && typeof window !== 'undefined') {
        try {
            const saved = window.localStorage?.getItem(USAGE_SCOPE_STORAGE_KEY);
            if (saved === 'mine' || saved === 'team') return saved;
        } catch {
            // Ignore storage access errors in restricted webviews.
        }
    }
    return 'team';
}

export function UsageAnalyticsPanel({ onClose, renderQuota }: { onClose?: () => void; renderQuota?: (quota: ReturnType<typeof useAccountQuota>) => React.ReactNode } = {}) {
    const [period, setPeriod] = React.useState<UsagePeriod>('today');
    const [monthOffset, setMonthOffset] = React.useState(0);
    const [activeTab, setActiveTab] = React.useState<UsageDashboardTab>('overview');
    const [preferredScope, setPreferredScope] = React.useState<UsageQueryScope>(readInitialUsageScope);
    const [pickedIdentity, setPickedIdentity] = React.useState<IdentityFilter>('all');
    const currentAccount = useCurrentLmcAccount();
    const sharingOverview = useAdminSharingOverview(0);
    const effectiveScope: UsageQueryScope = currentAccount.canViewTeamUsage ? preferredScope : 'mine';
    const handleViewScope = React.useCallback((next: UsageQueryScope) => {
        setPreferredScope(next);
        if (Platform.OS === 'web' && typeof window !== 'undefined') {
            try {
                window.localStorage?.setItem(USAGE_SCOPE_STORAGE_KEY, next);
            } catch {
                // Ignore storage write errors.
            }
        }
    }, []);
    // The filter is about the team; one's own figures are one's own.
    const identityFilter: IdentityFilter = effectiveScope === 'team' ? pickedIdentity : 'all';
    const handleSwitchToTeamOverview = React.useCallback(() => {
        handleViewScope('team');
        setActiveTab('overview');
    }, [handleViewScope]);
    const data = useUsageAnalytics(period, period === 'month' ? monthOffset : 0, effectiveScope);
    const sessions = useAllSessions(), machines = useAllMachines({ includeOffline: true });
    const pinnedProjectsRaw = useSetting('pinnedProjects');
    const projectSessions = React.useMemo(() => {
        const map: Record<string, { projectId?: string | null; metadata?: { path?: string | null; projectKey?: string | null; canonicalProjectPath?: string | null } | null }> = {};
        for (const s of sessions) {
            map[s.id] = {
                projectId: (s as { projectId?: string | null }).projectId ?? null,
                metadata: s.metadata ?? null,
            };
        }
        return map;
    }, [sessions]);
    const pinnedProjects = React.useMemo(
        () => (Array.isArray(pinnedProjectsRaw)
            ? pinnedProjectsRaw
                .filter(p => Boolean(p && typeof p.path === 'string' && typeof p.id === 'string'))
                .map(p => ({ id: p.id, name: p.alias || p.name, path: p.path }))
            : []),
        [pinnedProjectsRaw],
    );
    const projectSecretBase64 = sync.getCredentials()?.secret ?? null;
    const roles = React.useMemo(() => usageSessionRoles(sessions), [sessions]);
    const ownedSessionIds = React.useMemo(() => new Set(sessions.map(s => s.id)), [sessions]);
    const { sessionNames, sessionOwners } = React.useMemo(() => {
        const names: Record<string, string> = {};
        const owners: Record<string, string> = {};
        for (const s of sessions) {
            names[s.id] = getSessionName(s);
        }
        const accountsMap = data.sessionAccounts;
        if (accountsMap) {
            for (const [sid, aid] of Object.entries(accountsMap)) {
                if (ownedSessionIds.has(sid)) continue;
                const ownerLabel = sharingOverview.memberNameById[aid] || aid.slice(-8);
                if (aid !== currentAccount.accountId) {
                    owners[sid] = ownerLabel;
                }
                names[sid] = `${ownerLabel} · ${t('lmc.usage.sessionFallback', { id: sid.slice(-8) })}`;
            }
        }
        return { sessionNames: names, sessionOwners: owners };
    }, [sessions, ownedSessionIds, data.sessionAccounts, sharingOverview.memberNameById, currentAccount.accountId]);
    const showQuota = currentAccount.showQuota;
    const quota = useAccountQuota({ enabled: showQuota });
    const router = useRouter();
    const teamRange = React.useMemo(
        () => usageRange(period, data.now, period === 'month' ? monthOffset : 0),
        [period, data.now, monthOffset],
    );
    const accountScope = currentAccount.accountId ?? '';
    const canViewDispatch = currentAccount.role === 'admin' || currentAccount.role === 'co_admin';
    // Owned here, above the tab switch: rows survive leaving and re-entering tabs and reset on account switch.
    const teamBreakdown = useTeamBreakdown(teamRange, data.updatedAt ?? 0, currentAccount.canViewTeamUsage, accountScope, identityFilter);
    const machineDispatch = useMachineDispatch(
        canViewDispatch ? teamRange : undefined,
        data.updatedAt ?? 0,
        canViewDispatch && activeTab === 'devices',
        accountScope,
    );
    // One read feeds every tab's pool names; it only polls while the pool dashboard is on screen.
    const clusterOverview = useClusterOverview(canViewDispatch, activeTab === 'pools' ? 20_000 : undefined);
    const clusterView = canViewDispatch ? clusterOverview.view : null;
    const pools = React.useMemo(
        () => (!canViewDispatch ? undefined : clusterView && clusterView.pools.length > 0
            ? clusterView.pools.map(({ id, name, isDefault }) => ({ id, name, isDefault }))
            : data.pools),
        [canViewDispatch, clusterView, data.pools],
    );
    const machinePools = React.useMemo(() => buildMachinePoolMap(clusterView, data.machinePools), [clusterView, data.machinePools]);
    const departmentNames = React.useMemo(
        () => Object.fromEntries((clusterView?.pools ?? []).flatMap((pool) => pool.departmentNames ?? []).map((row) => [row.deptId, row.path])),
        [clusterView],
    );
    const machineNames = Object.fromEntries(machines.map(m => [m.id, machineDisplayName(m, m.id.slice(-6))]));
    const [overviewMetrics, setOverviewMetrics] = React.useState<UsageOverviewMetricsResponse | null>(null);
    const [metricsIdentity, setMetricsIdentity] = React.useState<IdentityFilter>('all');
    React.useEffect(() => {
        let alive = true;
        void fetchUsageOverviewMetrics(teamRange.start, teamRange.end, effectiveScope, identityFilter)
            .then((res) => {
                if (alive) { setOverviewMetrics(res); setMetricsIdentity(identityFilter); }
            })
            .catch(() => {
                // Keep previous snapshot cleanly on transient errors or older servers.
            });
        return () => {
            alive = false;
        };
    }, [teamRange.start, teamRange.end, effectiveScope, identityFilter, data.updatedAt]);
    const identityBreakdown = effectiveScope === 'team'
        ? teamBreakdown.identityBreakdown ?? (overviewMetrics?.scope === 'team' && overviewMetrics.range?.start === teamRange.start ? readIdentityBreakdown(overviewMetrics.identityBreakdown) : null)
        : null;
    const { identityByAccount } = teamBreakdown;
    const records = React.useMemo(
        () => recordsOfIdentity(data.records, identityFilter, data.sessionAccounts, identityByAccount),
        [data.records, data.sessionAccounts, identityFilter, identityByAccount],
    );
    return <UsageDashboard {...data} records={records} period={period} onPeriod={setPeriod} onRefresh={data.refresh}
        activeTab={activeTab} onActiveTab={setActiveTab}
        viewScope={currentAccount.canViewTeamUsage ? effectiveScope : undefined}
        onViewScope={currentAccount.canViewTeamUsage ? handleViewScope : undefined}
        overviewMetrics={overviewMetrics?.scope === effectiveScope && metricsIdentity === identityFilter ? overviewMetrics : null}
        identityFilter={identityFilter}
        onIdentityFilter={identityBreakdown || identityFilter !== 'all' ? setPickedIdentity : undefined}
        identityBreakdown={identityBreakdown}
        monthOffset={monthOffset} onMonth={setMonthOffset} quotaSnapshot={showQuota ? quota.snapshot : null}
        sessionNames={sessionNames}
        projectSessions={projectSessions}
        pinnedProjects={pinnedProjects}
        projectSecretBase64={projectSecretBase64}
        sessionOwners={sessionOwners}
        ownedSessionIds={ownedSessionIds}
        sessionRoles={roles}
        machineNames={machineNames}
        pools={pools}
        machinePools={machinePools}
        computePools={canViewDispatch && !clusterOverview.unavailable ? (
            <ComputePoolsLivePanel overview={clusterOverview} canEdit={currentAccount.isAdmin} machineName={id => machineNames[id]} />
        ) : undefined}
        aiTraffic={showQuota ? machines.map(m => ({ id: m.id, name: machineDisplayName(m, m.id.slice(-6)), traffic: aiTrafficOf(m) })) : undefined}
        dispatchRange={canViewDispatch ? teamRange : undefined}
        dispatchState={canViewDispatch ? machineDispatch : undefined}
        refreshTick={data.updatedAt ?? 0}
        teamBreakdown={currentAccount.canViewTeamUsage ? (
            <TeamUserAnalyticsSection
                range={teamRange}
                refreshTick={data.updatedAt ?? 0}
                users={teamBreakdown.users}
                departments={teamBreakdown.departments}
                computePools={teamBreakdown.computePools}
                departmentNames={departmentNames}
                loading={teamBreakdown.loading}
                refreshing={teamBreakdown.refreshing}
                error={teamBreakdown.error}
                viewScope={effectiveScope}
                onSwitchToTeamOverview={handleSwitchToTeamOverview}
            />
        ) : undefined}
        onSession={id => {
            if (!ownedSessionIds.has(id)) return;
            onClose?.();
            router.push(`/session/${id}`);
        }}
        quota={showQuota ? (renderQuota ? renderQuota(quota) : <AccountQuotaCards {...quota} columns="auto" onRefresh={quota.refresh} />) : undefined} />;
}
