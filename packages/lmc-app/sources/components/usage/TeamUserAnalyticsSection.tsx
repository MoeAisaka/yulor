import * as React from 'react';
import { View } from 'react-native';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { usePaneMotion } from '@/hooks/usePaneMotion';
import { Ionicons } from '@expo/vector-icons';
import { useUnistyles } from 'react-native-unistyles';
import { Text } from '@/components/StyledText';
import { StableTabLabel } from '@/components/ui/StableTabLabel';
import { ProviderIcon } from '@/components/ProviderIcon';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import { compactTokens, type UsageTimeRange } from '@/sync/usageAnalytics';
import type { UsageQueryScope } from '@/sync/useUsageAnalytics';
import type { TeamComputePoolUsageRow, TeamDepartmentUsageRow, TeamUserUsageRow } from '@/sync/apiUsage';
import { uiSegmented, uiSegmentedColors } from '@/components/ui/tokens';
import {
    buildDepartmentCards,
    buildDepartmentMemberCsv,
    buildDepartmentSummaryCsv,
    departmentCsvFilename,
    downloadCsv,
    hasDepartmentData,
    resolveDepartmentRows,
    type DepartmentCsvLabels,
    type DepartmentUsageDepth,
} from '@/utils/lmc/departmentUsage';
import {
    buildPoolMemberCsv,
    buildPoolSummaryCsv,
    departmentNameIndex,
    poolCsvFilename,
    resolvePoolRows,
} from '@/utils/lmc/poolUsage';
import { clusterPoolLabel } from '@/utils/lmc/clusterPools';
import { PoolChip } from './PoolBits';
import { TeamComputePoolUsageView } from './TeamComputePoolUsageView';
import { TeamDepartmentUsageView } from './TeamDepartmentUsageView';
import { useTeamBreakdown } from './useTeamBreakdown';
import { useAdminSharingOverview } from '@/sync/adminSharingOverview';
import { formatMemberUsernameWithNote } from '@/utils/lmc/memberDisplayName';
import { SpecialistTag } from '@/components/lmc/IdentityControls';
import { specialistOwnerLine } from '@/utils/lmc/accountIdentityLabels';
import { isSpecialistIdentity } from '@/utils/lmc/accountIdentity';
import { getCurrentLanguage, isChineseLanguage, t } from '@/text';

const ENGINE_COLORS: Record<string, string> = {
    claude: '#DE7358',
    codex: '#0060F0',
    agy: '#4D9C78',
};

const ENGINE_LABELS: Record<string, string> = {
    claude: 'Claude',
    codex: 'Codex',
    agy: 'Antigravity',
};

function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function formatMemMb(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return '—';
    const mb = bytes / (1024 * 1024);
    return mb >= 1024 ? `${(mb / 1024).toFixed(2)} GB` : `${Math.round(mb)} MB`;
}

function peakActiveHourLabel(hourly: TeamUserUsageRow['hourlyActivity']): string {
    let bestHour = -1;
    let bestVal = 0;
    for (const h of hourly) {
        const score = h.requests > 0 ? h.requests : h.tokens;
        if (score > bestVal) {
            bestVal = score;
            bestHour = h.hour;
        }
    }
    if (bestHour < 0) return '—';
    return `${String(bestHour).padStart(2, '0')}:00–${String((bestHour + 1) % 24).padStart(2, '0')}:00`;
}

function formatTeamTrafficSummary(traffic: TeamUserUsageRow['traffic'], zh: boolean): {
    inlineValue: string;
    cardTitle: string;
    cardPrimary: string;
    cardSecondary: string;
} {
    const measuredTotal = traffic.aiTotalBytes ?? 0;
    const estTotal = traffic.estimatedAiBytes ?? 0;
    const effectiveTotal = traffic.effectiveAiBytes ?? traffic.totalBytes ?? 0;
    const effectiveUp = traffic.effectiveAiUpBytes ?? traffic.rxBytes ?? 0;
    const effectiveDown = traffic.effectiveAiDownBytes ?? traffic.txBytes ?? 0;
    const syncTotal = (traffic.syncRxBytes ?? 0) + (traffic.syncTxBytes ?? 0);
    const attBytes = traffic.attachmentBytes ?? 0;
    const source = traffic.aiSource ?? (measuredTotal > 0 ? 'measured' : effectiveTotal > 0 ? 'measured' : 'none');

    const cardTitle = zh ? 'AI 出网流量' : 'AI Outbound Traffic';
    const inlineValue = source === 'estimated'
        ? `~${formatBytes(effectiveTotal)}`
        : formatBytes(effectiveTotal);
    const cardPrimary = inlineValue;

    const parts: string[] = [];
    if (source === 'measured') {
        parts.push(zh
            ? `实测 · 上行 ${formatBytes(effectiveUp)} · 下行 ${formatBytes(effectiveDown)}`
            : `Measured · Up ${formatBytes(effectiveUp)} · Down ${formatBytes(effectiveDown)}`);
    } else if (source === 'hybrid') {
        parts.push(zh
            ? `实测 ${formatBytes(measuredTotal)} + 历史估算 ~${formatBytes(estTotal)}`
            : `Measured ${formatBytes(measuredTotal)} + Est. ~${formatBytes(estTotal)}`);
    } else if (source === 'estimated') {
        parts.push(zh
            ? `历史估算 · 上行 ~${formatBytes(effectiveUp)} · 下行 ~${formatBytes(effectiveDown)}`
            : `Est. · Up ~${formatBytes(effectiveUp)} · Down ~${formatBytes(effectiveDown)}`);
    } else {
        parts.push(zh ? '上行 0 B · 下行 0 B' : 'Up 0 B · Down 0 B');
    }
    if (syncTotal > 0) {
        parts.push(zh ? `同步 ${formatBytes(syncTotal)}` : `Sync ${formatBytes(syncTotal)}`);
    }
    if (attBytes > 0) {
        parts.push(zh ? `附件 ${formatBytes(attBytes)}（独立）` : `Files ${formatBytes(attBytes)} (separate)`);
    }

    return {
        inlineValue,
        cardTitle,
        cardPrimary,
        cardSecondary: parts.join(' · '),
    };
}

export type TeamUsageView = 'pool' | 'department' | 'member';
const TEAM_VIEW_ORDER: readonly TeamUsageView[] = ['pool', 'department', 'member'];

/** Column headings of both CSV exports, in the reader's language. */
export function departmentCsvLabels(): DepartmentCsvLabels {
    return {
        topDepartment: t('orgAccess.usage.csvTopDepartment'),
        subDepartment: t('orgAccess.usage.csvSubDepartment'),
        path: t('orgAccess.usage.csvPath'),
        members: t('orgAccess.usage.members'),
        activeMembers: t('orgAccess.usage.csvActiveMembers'),
        totalTokens: t('orgAccess.usage.csvTotalTokens'),
        input: t('orgAccess.usage.input'),
        output: t('orgAccess.usage.output'),
        cacheRead: t('orgAccess.usage.cacheRead'),
        cacheWrite: t('orgAccess.usage.cacheWrite'),
        requests: t('orgAccess.usage.csvRequests'),
        sessions: t('orgAccess.usage.sessions'),
        aiTrafficBytes: t('orgAccess.usage.csvAiTrafficBytes'),
        sharePct: t('orgAccess.usage.csvSharePct'),
        member: t('orgAccess.usage.csvMember'),
        username: t('orgAccess.usage.csvUsername'),
        role: t('orgAccess.usage.csvRole'),
        status: t('orgAccess.usage.csvStatus'),
        enabled: t('orgAccess.usage.csvEnabled'),
        disabled: t('orgAccess.usage.csvDisabled'),
        engines: t('orgAccess.usage.csvEngines'),
        total: t('orgAccess.usage.csvTotal'),
    };
}

/** Content-width segmented switch in the dashboard's own colours; every label stays whole. */
function UsageSegmented<T extends string>({ value, options, onChange, testIDPrefix }: {
    value: T;
    options: ReadonlyArray<{ value: T; label: string }>;
    onChange: (next: T) => void;
    testIDPrefix: string;
}) {
    const { theme } = useUnistyles();
    const palette = uiSegmentedColors(theme);
    return (
        <View
            accessibilityRole="radiogroup"
            style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                alignItems: 'center',
                gap: uiSegmented.gap,
                padding: uiSegmented.trackPadding,
                borderRadius: uiSegmented.trackRadius,
                backgroundColor: palette.track,
                maxWidth: '100%',
            }}
        >
            {options.map((option) => {
                const active = option.value === value;
                return (
                    <Pressable
                        key={option.value}
                        testID={`${testIDPrefix}-${option.value}`}
                        accessibilityRole="radio"
                        accessibilityLabel={option.label}
                        accessibilityState={{ checked: active }}
                        hitSlop={6}
                        onPress={() => { if (!active) onChange(option.value); }}
                        style={{
                            minHeight: uiSegmented.thumbHeight,
                            justifyContent: 'center',
                            paddingHorizontal: 11,
                            borderRadius: uiSegmented.thumbRadius,
                            backgroundColor: active ? palette.thumb : 'transparent',
                        }}
                    >
                        <StableTabLabel
                            label={option.label}
                            active={active}
                            color={active ? theme.colors.text : theme.colors.textSecondary}
                            style={uiSegmented.textSm}
                        />
                    </Pressable>
                );
            })}
        </View>
    );
}

export function TeamUserAnalyticsSection({
    range,
    refreshTick,
    viewScope,
    onSwitchToTeamOverview,
    users: controlledUsers,
    departments: controlledDepartments,
    computePools: controlledPools,
    departmentNames,
    loading: controlledLoading,
    refreshing: controlledRefreshing,
    error: controlledError,
}: {
    range: UsageTimeRange;
    refreshTick: number;
    viewScope?: UsageQueryScope;
    onSwitchToTeamOverview?: () => void;
    /**
     * Rows owned by a parent that outlives this tab (see `useTeamBreakdown`). Omit them and the
     * section fetches by itself, so standalone callers keep working.
     */
    users?: TeamUserUsageRow[] | null;
    /** The server's department rollup for `users`; omitted or null derives it from the member rows. */
    departments?: TeamDepartmentUsageRow[] | null;
    /** The server's compute pool rollup for `users`; omitted or null hides the pool view. */
    computePools?: TeamComputePoolUsageRow[] | null;
    /** Department names by id from the synced tree, for departments no member row names. */
    departmentNames?: Readonly<Record<string, string>>;
    loading?: boolean;
    refreshing?: boolean;
    error?: string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const zh = isChineseLanguage(getCurrentLanguage());
    const sharingOverview = useAdminSharingOverview(0);
    const controlled = controlledUsers !== undefined;
    const internal = useTeamBreakdown(range, refreshTick, !controlled);
    const rows = controlled ? controlledUsers : internal.users;
    const users = React.useMemo(() => rows ?? [], [rows]);
    const loading = controlled ? Boolean(controlledLoading) : internal.loading;
    const refreshing = controlled ? Boolean(controlledRefreshing) : internal.refreshing;
    const error = controlled ? (controlledError ?? '') : internal.error;
    const serverDepartments = controlled ? (controlledDepartments ?? null) : internal.departments;
    const [expandedAccountId, setExpandedAccountId] = React.useState<string | null>(null);
    // Null until the reader picks one: departments lead whenever there is department data.
    const [pickedView, setPickedView] = React.useState<TeamUsageView | null>(null);
    const [depth, setDepth] = React.useState<DepartmentUsageDepth>('top');
    const departmentsAvailable = React.useMemo(() => hasDepartmentData(users, serverDepartments), [users, serverDepartments]);
    const defaultPoolLabel = t('orgAccess.pools.defaultPool');
    const serverPools = controlled ? controlledPools : internal.computePools;
    const poolRows = React.useMemo(() => resolvePoolRows(serverPools, defaultPoolLabel), [serverPools, defaultPoolLabel]);
    const deptNames = React.useMemo(() => departmentNameIndex(users, departmentNames), [users, departmentNames]);
    // Pools lead once there is more than the default one; a picked view the data no longer backs is ignored.
    const defaultView: TeamUsageView = poolRows.length > 1 ? 'pool' : departmentsAvailable ? 'department' : 'member';
    const view: TeamUsageView = pickedView && (pickedView !== 'pool' || poolRows.length > 0) ? pickedView : defaultView;
    const paneMotion = usePaneMotion<TeamUsageView>(view, TEAM_VIEW_ORDER);
    const departmentRows = React.useMemo(
        () => resolveDepartmentRows(users, serverDepartments, t('orgAccess.department.unassigned')),
        [users, serverDepartments],
    );
    const departmentCards = React.useMemo(() => buildDepartmentCards(departmentRows, users, depth), [departmentRows, users, depth]);
    React.useEffect(() => {
        setExpandedAccountId((prev) => (prev && users.some((u) => u.accountId === prev) ? prev : null));
    }, [users]);

    const teamSummary = React.useMemo(() => {
        let totalTokens = 0;
        let totalRequests = 0;
        // People only: digital staff never widens what an average is divided by.
        let activeMembers = 0;
        let activeSpecialists = 0;
        let totalLiveMemoryBytes = 0;
        let totalAiTrafficBytes = 0;
        for (const u of users) {
            totalTokens += u.totals.totalTokens;
            totalRequests += u.totals.requests;
            if (u.totals.totalTokens > 0 || u.totals.requests > 0) {
                if (isSpecialistIdentity(u)) activeSpecialists += 1;
                else activeMembers += 1;
            }
            totalLiveMemoryBytes += u.memory.liveMemoryBytes || 0;
            totalAiTrafficBytes += u.traffic.effectiveAiBytes ?? u.traffic.totalBytes ?? 0;
        }
        return { totalTokens, totalRequests, activeMembers, activeSpecialists, totalLiveMemoryBytes, totalAiTrafficBytes };
    }, [users]);

    if (loading && rows === null) {
        // Cold load only: a calm card with the summary's and the rows' footprint, so nothing collapses or jumps.
        const bar = theme.dark ? 'rgba(255,255,255,0.07)' : 'rgba(15,23,42,0.06)';
        return (
            <View testID="team-usage-skeleton" accessibilityRole="progressbar" accessibilityLabel={t('lmc.usage.loadingRecords')} style={{ gap: 10 }}>
                <View style={{ borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, paddingHorizontal: 14, paddingVertical: 12, minHeight: 64, justifyContent: 'center', gap: 8 }}>
                    <View style={{ width: 120, height: 12, borderRadius: 6, backgroundColor: bar }} />
                    <View style={{ width: '70%', height: 10, borderRadius: 5, backgroundColor: bar }} />
                </View>
                {[0, 1, 2].map((i) => (
                    <View key={i} style={{ borderRadius: 12, borderWidth: 1, borderColor: colors.border, backgroundColor: theme.colors.surface, paddingHorizontal: 12, paddingVertical: 12, minHeight: 68, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                        <View style={{ width: 32, height: 32, borderRadius: 16, backgroundColor: bar }} />
                        <View style={{ flex: 1, gap: 7 }}>
                            <View style={{ width: '38%', height: 12, borderRadius: 6, backgroundColor: bar }} />
                            <View style={{ width: '62%', height: 9, borderRadius: 5, backgroundColor: bar }} />
                        </View>
                    </View>
                ))}
            </View>
        );
    }

    if (error && users.length === 0) {
        return (
            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>{error}</Text>
        );
    }

    if (users.length === 0) {
        return (
            <Text style={{ fontSize: 12.5, color: theme.colors.textSecondary }}>{t('lmc.usage.teamUsersEmpty')}</Text>
        );
    }

    const maxTeamTokens = Math.max(1, ...users.map((u) => u.totals.totalTokens));
    const memberName = (user: TeamUserUsageRow) =>
        (sharingOverview.loaded ? sharingOverview.memberNameById[user.accountId] : undefined)
        || formatMemberUsernameWithNote(user.username, user.adminNote || user.displayName);
    const roleLabel = (role: TeamUserUsageRow['role']) =>
        role === 'admin' ? t('lmc.sharing.roleAdmin') : role === 'executive' ? t('lmc.sharing.roleExecutive') : role === 'co_admin' ? t('lmc.sharing.roleCoAdmin') : t('lmc.sharing.roleMember');
    const finishExport = (saved: boolean) =>
        void import('@/components/lmc/Toast')
            .then((m) => m.showToast(saved ? t('orgAccess.usage.exported') : t('orgAccess.usage.exportUnavailable'), saved ? 'info' : 'error'))
            .catch(() => {});
    const exportPoolCsv = (kind: 'summary' | 'members') => {
        const labels = {
            ...departmentCsvLabels(),
            pool: t('orgAccess.usage.csvPool'),
            hosts: t('orgAccess.usage.csvHosts'),
            departments: t('orgAccess.usage.boundDepartments'),
        };
        finishExport(downloadCsv(poolCsvFilename(kind, range), kind === 'summary'
            ? buildPoolSummaryCsv(poolRows, labels, deptNames)
            : buildPoolMemberCsv(poolRows, users, labels, { defaultLabel: defaultPoolLabel, displayName: memberName, roleLabel })));
    };
    /** Both files cover exactly the range on screen and the rows on screen. */
    const exportCsv = (kind: 'summary' | 'members') => {
        const labels = departmentCsvLabels();
        const content = kind === 'summary'
            ? buildDepartmentSummaryCsv(departmentRows, labels)
            : buildDepartmentMemberCsv(departmentRows, users, labels, {
                unassignedName: t('orgAccess.department.unassigned'),
                displayName: memberName,
                roleLabel,
            });
        finishExport(downloadCsv(departmentCsvFilename(kind, range), content));
    };

    return (
        <View style={{ gap: 10 }} testID="team-user-analytics-section" accessibilityState={{ busy: refreshing }}>
            {/* Compact 1-row team summary bar (model distribution lives in Overview to avoid duplication) */}
            <View
                testID="team-usage-summary-card"
                style={{
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: colors.border,
                    backgroundColor: theme.colors.surface,
                    paddingHorizontal: 14,
                    paddingVertical: 12,
                    flexDirection: 'row',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    flexWrap: 'wrap',
                    gap: 10,
                }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.text }}>
                        {t('lmc.usage.teamSummaryTitle')}
                    </Text>
                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                        {t('lmc.usage.teamSummaryActiveMembers', { count: teamSummary.activeMembers })}
                    </Text>
                    {teamSummary.activeSpecialists > 0 && (
                        <Text testID="team-usage-active-specialists" style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {`${t('lmc.identity.specialists')} ${teamSummary.activeSpecialists} · ${t('lmc.identity.humansOnly')}`}
                        </Text>
                    )}
                    {viewScope === 'mine' && onSwitchToTeamOverview && (
                        <Pressable
                            accessibilityRole="button"
                            onPress={onSwitchToTeamOverview}
                            style={({ pressed }) => ({
                                paddingHorizontal: 8,
                                paddingVertical: 3,
                                borderRadius: 999,
                                backgroundColor: theme.dark ? 'rgba(0,96,240,0.22)' : 'rgba(0,96,240,0.08)',
                                opacity: pressed ? 0.72 : 1,
                            })}
                        >
                            <Text style={{ fontSize: 11.5, fontWeight: '600', color: colors.brandInk }}>
                                {t('lmc.usage.teamSwitchToOverview')}
                            </Text>
                        </Pressable>
                    )}
                </View>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', rowGap: 8, columnGap: 16 }}>
                    <MetricInline label={t('lmc.usage.teamColTokens')} value={compactTokens(teamSummary.totalTokens)} />
                    <MetricInline label={t('lmc.usage.teamColRequests')} value={`${teamSummary.totalRequests}`} />
                    <MetricInline label={t('lmc.usage.teamColMemory')} value={formatMemMb(teamSummary.totalLiveMemoryBytes)} />
                    <MetricInline label={zh ? 'AI 流量' : 'AI Traffic'} value={formatBytes(teamSummary.totalAiTrafficBytes)} />
                </View>
            </View>
            {/* View switch, department depth and the two exports of the range on screen */}
            <View
                testID="team-usage-view-toolbar"
                style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}
            >
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                    <UsageSegmented<TeamUsageView>
                        testIDPrefix="team-usage-view"
                        value={view}
                        onChange={setPickedView}
                        options={[
                            ...(poolRows.length > 0 ? [{ value: 'pool' as const, label: t('orgAccess.usage.viewByPool') }] : []),
                            { value: 'department', label: t('orgAccess.usage.viewByDepartment') },
                            { value: 'member', label: t('orgAccess.usage.viewByMember') },
                        ]}
                    />
                    {view === 'department' && (
                        <UsageSegmented<DepartmentUsageDepth>
                            testIDPrefix="team-usage-depth"
                            value={depth}
                            onChange={setDepth}
                            options={[
                                { value: 'top', label: t('orgAccess.usage.depthTop') },
                                { value: 'leaf', label: t('orgAccess.usage.depthLeaf') },
                            ]}
                        />
                    )}
                    {view === 'department' && (
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {t('orgAccess.usage.deptCount', { count: departmentCards.length })}
                        </Text>
                    )}
                    {view === 'pool' && (
                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>
                            {t('orgAccess.usage.poolCount', { count: poolRows.length })}
                        </Text>
                    )}
                </View>
                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
                    {([
                        ['summary', view === 'pool' ? t('orgAccess.usage.exportPoolSummary') : t('orgAccess.usage.exportSummary')],
                        ['members', view === 'pool' ? t('orgAccess.usage.exportPoolMembers') : t('orgAccess.usage.exportMembers')],
                    ] as const).map(([kind, label]) => (
                        <Pressable
                            key={kind}
                            testID={`team-usage-export-${kind}`}
                            accessibilityRole="button"
                            accessibilityLabel={label}
                            hitSlop={6}
                            onPress={() => (view === 'pool' ? exportPoolCsv(kind) : exportCsv(kind))}
                            style={({ pressed }) => ({
                                flexDirection: 'row',
                                alignItems: 'center',
                                gap: 5,
                                minHeight: 28,
                                paddingHorizontal: 10,
                                borderRadius: 8,
                                borderWidth: 1,
                                borderColor: colors.border,
                                backgroundColor: theme.colors.surface,
                                opacity: pressed ? 0.72 : 1,
                            })}
                        >
                            <Ionicons name="download-outline" size={13} color={theme.colors.textSecondary} />
                            <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text }}>{label}</Text>
                        </Pressable>
                    ))}
                </View>
            </View>
            <View key={view} testID={`team-usage-pane-${view}`} {...paneMotion} style={{ gap: 10 }}>
            {view === 'pool' && (
                <TeamComputePoolUsageView
                    rows={poolRows}
                    users={users}
                    teamTokens={teamSummary.totalTokens}
                    departmentNames={deptNames}
                    memberName={memberName}
                />
            )}
            {view === 'department' && (
                <TeamDepartmentUsageView
                    cards={departmentCards}
                    users={users}
                    teamTokens={teamSummary.totalTokens}
                    memberName={memberName}
                />
            )}
            {view === 'member' && users.map((user) => {
                const expanded = expandedAccountId === user.accountId;
                const engineEntries = Object.entries(user.engines).sort((a, b) => b[1].tokens - a[1].tokens);
                const maxHourReq = Math.max(1, ...user.hourlyActivity.map((h) => h.requests));
                const maxHourTok = Math.max(1, ...user.hourlyActivity.map((h) => h.tokens));
                const tokenSharePct = Math.min(100, (user.totals.totalTokens / maxTeamTokens) * 100);
                const liveMemberLabel = sharingOverview.loaded ? sharingOverview.memberNameById[user.accountId] : undefined;
                const displayUsername = liveMemberLabel || formatMemberUsernameWithNote(user.username, user.adminNote || user.displayName);
                const trafficView = formatTeamTrafficSummary(user.traffic, zh);

                return (
                    <View
                        key={user.accountId}
                        style={{
                            borderRadius: 12,
                            borderWidth: 1,
                            borderColor: expanded ? colors.brand : colors.border,
                            backgroundColor: theme.dark ? 'rgba(255,255,255,0.025)' : '#F9FAFC',
                            overflow: 'hidden',
                        }}
                    >
                        <Pressable
                            accessibilityRole="button"
                            accessibilityState={{ expanded }}
                            onPress={() => setExpandedAccountId(expanded ? null : user.accountId)}
                            style={{
                                padding: 12,
                                gap: 8,
                                ...(expanded
                                    ? { borderTopLeftRadius: 11, borderTopRightRadius: 11, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
                                    : { borderRadius: 11 }),
                            }}
                        >
                            {/* Header row: user identity + core KPI pills */}
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 10, columnGap: 12 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8, flexShrink: 1, minWidth: 0 }}>
                                    <SmoothChevron
                                        expanded={expanded}
                                        mode="forward-down"
                                        size={15}
                                        color={theme.colors.textSecondary}
                                    />
                                    <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.text }}>
                                        {displayUsername}
                                    </Text>
                                    {isSpecialistIdentity(user) ? (
                                        <>
                                            <SpecialistTag testID={`team-member-specialist-${user.accountId}`} identity={user} fallbackId={user.accountId} />
                                            {specialistOwnerLine(user) ? <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>{specialistOwnerLine(user)}</Text> : null}
                                        </>
                                    ) : <View
                                        style={{
                                            paddingHorizontal: 7,
                                            paddingVertical: 1.5,
                                            borderRadius: 999,
                                            borderWidth: 1,
                                            borderColor: user.role === 'admin'
                                                ? colors.brand
                                                : user.role === 'executive'
                                                    ? (theme.dark ? 'rgba(251,191,36,0.45)' : 'rgba(217,119,6,0.35)')
                                                    : user.role === 'co_admin'
                                                        ? (theme.dark ? 'rgba(74,222,128,0.45)' : 'rgba(22,163,74,0.35)')
                                                        : colors.border,
                                            backgroundColor: user.role === 'admin'
                                                ? (theme.dark ? 'rgba(0,96,240,0.22)' : 'rgba(0,96,240,0.08)')
                                                : user.role === 'executive'
                                                    ? (theme.dark ? 'rgba(217,119,6,0.22)' : 'rgba(217,119,6,0.1)')
                                                    : user.role === 'co_admin'
                                                        ? (theme.dark ? 'rgba(22,163,74,0.22)' : 'rgba(22,163,74,0.1)')
                                                        : 'transparent',
                                        }}
                                    >
                                        <Text
                                            style={{
                                                fontSize: 10.5,
                                                fontWeight: '600',
                                                color: user.role === 'admin'
                                                    ? colors.brandInk
                                                    : user.role === 'executive'
                                                        ? (theme.dark ? '#FDE68A' : '#B45309')
                                                        : user.role === 'co_admin'
                                                            ? (theme.dark ? '#86EFAC' : '#15803D')
                                                            : theme.colors.textSecondary,
                                            }}
                                        >
                                            {user.role === 'admin'
                                                ? t('lmc.sharing.roleAdmin')
                                                : user.role === 'executive'
                                                    ? t('lmc.sharing.roleExecutive')
                                                    : user.role === 'co_admin'
                                                        ? t('lmc.sharing.roleCoAdmin')
                                                        : t('lmc.sharing.roleMember')}
                                        </Text>
                                    </View>}
                                    {user.computePool && poolRows.length > 0 && (
                                        <PoolChip
                                            testID={`team-member-pool-${user.accountId}`}
                                            icon="layers-outline"
                                            tone={user.computePool.isDefault ? 'neutral' : 'accent'}
                                            label={clusterPoolLabel(user.computePool, defaultPoolLabel)}
                                        />
                                    )}
                                    {user.computePool?.extraPoolIds?.length && poolRows.length > 0 ? (
                                        <PoolChip testID={`team-member-extra-pools-${user.accountId}`} label={`+${user.computePool.extraPoolIds.length}`} />
                                    ) : null}
                                    {!user.enabled && (
                                        <Text style={{ fontSize: 11, color: theme.colors.textDestructive }}>
                                            {t('lmc.sharing.disabledBadge')}
                                        </Text>
                                    )}
                                </View>

                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', rowGap: 8, columnGap: 16, maxWidth: '100%', minWidth: 0, flexShrink: 1 }}>
                                    <MetricInline label={t('lmc.usage.teamColTokens')} value={compactTokens(user.totals.totalTokens)} />
                                    <MetricInline
                                        label={t('lmc.usage.teamColRequests')}
                                        value={`${user.totals.requests} (${user.frequency.requestsPerHour}/h)`}
                                    />
                                    <MetricInline
                                        label={t('lmc.usage.teamColMemory')}
                                        value={formatMemMb(user.memory.liveMemoryBytes || user.memory.peakMemoryBytes)}
                                    />
                                    <MetricInline
                                        label={zh ? 'AI 流量' : 'AI Traffic'}
                                        value={trafficView.inlineValue}
                                    />
                                    <MetricInline
                                        label={t('lmc.usage.teamColPeakHour')}
                                        value={peakActiveHourLabel(user.hourlyActivity)}
                                    />
                                </View>
                            </View>

                            {/* Relative token bar */}
                            <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border, overflow: 'hidden' }}>
                                <View style={{ height: 4, width: `${tokenSharePct}%`, backgroundColor: colors.brand, borderRadius: 2 }} />
                            </View>
                        </Pressable>

                        <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                            <View
                                style={{
                                    paddingHorizontal: 14,
                                    paddingBottom: 14,
                                    paddingTop: 10,
                                    borderTopWidth: 1,
                                    borderTopColor: colors.border,
                                    gap: 14,
                                }}
                            >
                                {/* Row 1: Memory, Traffic, Request Frequency cards */}
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
                                    <DetailMetricCard
                                        title={t('lmc.usage.teamMemoryCardTitle')}
                                        primary={formatMemMb(user.memory.liveMemoryBytes)}
                                        secondary={t('lmc.usage.teamMemoryDetail', {
                                            peak: formatMemMb(user.memory.peakMemoryBytes),
                                            sessions: user.memory.activeSessions,
                                        })}
                                    />
                                    <DetailMetricCard
                                        title={trafficView.cardTitle}
                                        primary={trafficView.cardPrimary}
                                        secondary={trafficView.cardSecondary}
                                    />
                                    <DetailMetricCard
                                        title={t('lmc.usage.teamFreqCardTitle')}
                                        primary={`${user.totals.requests}`}
                                        secondary={t('lmc.usage.teamFreqDetail', {
                                            avg: user.frequency.requestsPerHour,
                                            peak: user.frequency.peakRequestsPerHour,
                                            lastHour: user.frequency.requestsLastHour,
                                        })}
                                    />
                                </View>

                                {/* Row 2: CLI Engine breakdown */}
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                        {t('lmc.usage.teamCliBreakdown')}
                                    </Text>
                                    {engineEntries.length === 0 ? (
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>—</Text>
                                    ) : (
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
                                            {engineEntries.map(([eng, info]) => (
                                                <View
                                                    key={eng}
                                                    style={{
                                                        flexDirection: 'row',
                                                        alignItems: 'center',
                                                        gap: 6,
                                                        paddingHorizontal: 10,
                                                        paddingVertical: 5,
                                                        borderRadius: 9,
                                                        borderWidth: 1,
                                                        borderColor: colors.border,
                                                        backgroundColor: theme.colors.surface,
                                                    }}
                                                >
                                                    <ProviderIcon kind={eng} size={13} />
                                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.text }}>
                                                        {ENGINE_LABELS[eng] ?? eng}
                                                    </Text>
                                                    <Text style={{ fontSize: 12, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                                        {compactTokens(info.tokens)} · {info.requests} req
                                                    </Text>
                                                </View>
                                            ))}
                                        </View>
                                    )}
                                </View>

                                {/* Row 3: Model usage breakdown */}
                                <View style={{ gap: 6 }}>
                                    <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                        {t('lmc.usage.teamModelBreakdown')}
                                    </Text>
                                    {user.models.length === 0 ? (
                                        <Text style={{ fontSize: 12, color: theme.colors.textSecondary }}>{t('lmc.usage.noModelRecords')}</Text>
                                    ) : (
                                        <View style={{ gap: 6 }}>
                                            {user.models.slice(0, 6).map((m) => {
                                                const pct = Math.min(100, (m.tokens / Math.max(1, user.totals.totalTokens)) * 100);
                                                return (
                                                    <View key={`${m.engine}:${m.model}`} style={{ gap: 4 }}>
                                                        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                                            <Text numberOfLines={1} style={{ flex: 1, fontSize: 12, color: theme.colors.text }}>
                                                                {ENGINE_LABELS[m.engine] ?? m.engine} · {m.model}
                                                            </Text>
                                                            <Text style={{ fontSize: 12, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                                                {compactTokens(m.tokens)} ({m.requests})
                                                            </Text>
                                                        </View>
                                                        <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border }}>
                                                            <View
                                                                style={{
                                                                    height: 4,
                                                                    width: `${pct}%`,
                                                                    borderRadius: 2,
                                                                    backgroundColor: ENGINE_COLORS[m.engine] ?? colors.brand,
                                                                }}
                                                            />
                                                        </View>
                                                    </View>
                                                );
                                            })}
                                        </View>
                                    )}
                                </View>

                                {/* Row 4: 24-Hour Active Hours Heatmap */}
                                <View style={{ gap: 6 }}>
                                    <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 6 }}>
                                        <Text style={{ fontSize: 12, fontWeight: '600', color: theme.colors.textSecondary }}>
                                            {t('lmc.usage.teamActiveHoursTitle')}
                                        </Text>
                                        <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>
                                            {t('lmc.usage.teamPeakWindow', { window: peakActiveHourLabel(user.hourlyActivity) })}
                                        </Text>
                                    </View>
                                    <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 3, height: 46 }}>
                                        {user.hourlyActivity.map((slot) => {
                                            const ratio = slot.requests > 0
                                                ? slot.requests / maxHourReq
                                                : (slot.tokens > 0 ? slot.tokens / maxHourTok : 0);
                                            const barH = Math.max(3, Math.round(ratio * 34));
                                            return (
                                                <View key={slot.hour} style={{ flex: 1, alignItems: 'center', gap: 3 }}>
                                                    <View
                                                        style={{
                                                            width: '100%',
                                                            height: barH,
                                                            borderRadius: 2,
                                                            backgroundColor: ratio > 0
                                                                ? colors.brand
                                                                : colors.border,
                                                            opacity: ratio > 0 ? Math.max(0.28, ratio) : 0.45,
                                                        }}
                                                    />
                                                    {slot.hour % 4 === 0 ? (
                                                        <Text style={{ fontSize: 9.5, color: theme.colors.textSecondary, fontVariant: ['tabular-nums'] }}>
                                                            {String(slot.hour).padStart(2, '0')}
                                                        </Text>
                                                    ) : (
                                                        <Text style={{ fontSize: 9.5, color: 'transparent' }}>0</Text>
                                                    )}
                                                </View>
                                            );
                                        })}
                                    </View>
                                </View>
                            </View>
                        </SmoothCollapsible>
                    </View>
                );
            })}
            </View>
        </View>
    );
}

function MetricInline({ label, value }: { label: string; value: string }) {
    const { theme } = useUnistyles();
    return (
        <View style={{ alignItems: 'flex-start', minWidth: 64, maxWidth: '100%' }}>
            <Text style={{ fontSize: 10.5, color: theme.colors.textSecondary }}>{label}</Text>
            <Text style={{ fontSize: 12.5, fontWeight: '600', color: theme.colors.text, fontVariant: ['tabular-nums'] }}>
                {value}
            </Text>
        </View>
    );
}

function DetailMetricCard({ title, primary, secondary }: { title: string; primary: string; secondary: string }) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    return (
        <View
            style={{
                flexGrow: 1,
                flexBasis: 190,
                minWidth: 0,
                maxWidth: '100%',
                padding: 10,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: colors.border,
                backgroundColor: theme.colors.surface,
                gap: 4,
            }}
        >
            <Text style={{ fontSize: 11.5, color: theme.colors.textSecondary }}>{title}</Text>
            <Text style={{ fontSize: 17, fontWeight: '600', color: theme.colors.text, fontVariant: ['tabular-nums'] }}>
                {primary}
            </Text>
            <Text style={{ fontSize: 11, color: theme.colors.textSecondary }}>{secondary}</Text>
        </View>
    );
}
