import * as React from 'react';
import { View } from 'react-native';
import { useUnistyles } from 'react-native-unistyles';
import { InteractionPressable as Pressable } from '@/components/InteractionPressable';
import { Text } from '@/components/StyledText';
import { lmcColors } from '@/components/lmc/lmcColors';
import { SmoothChevron, SmoothCollapsible } from '@/components/lmc/SmoothCollapsible';
import type { TeamComputePoolBorrowedDepartmentRow, TeamComputePoolUsageRow, TeamUserUsageRow } from '@/sync/apiUsage';
import { compactTokens } from '@/sync/usageAnalytics';
import { UNASSIGNED_DEPARTMENT_ID, departmentMembers, sharePctOf, userAiTrafficBytes } from '@/utils/lmc/departmentUsage';
import { t } from '@/text';
import { PoolChip } from './PoolBits';
import { BreakdownLine, Metric, UsageEngineBreakdown, formatUsageBytes, pct } from './TeamDepartmentUsageView';

/** "Product / Design"; the parent is left out when the department is a top-level one. */
function borrowedDepartmentName(row: TeamComputePoolBorrowedDepartmentRow): string {
    if (row.deptId === UNASSIGNED_DEPARTMENT_ID) return t('orgAccess.department.unassigned');
    return row.topDeptName && row.topDeptId !== row.deptId ? `${row.topDeptName} / ${row.deptName}` : row.deptName || row.deptId;
}

/**
 * One card per compute pool, idle pools included: members, tokens and share of the team.
 * Expanding shows the token split, engines and models, the bound departments, what other
 * pools' members spent here, what each host served, and the members: those whose primary
 * pool this is apart from those only authorized to use it.
 */
export function TeamComputePoolUsageView({ rows, users, teamTokens, departmentNames, memberName }: {
    /** Already localized by `resolvePoolRows`. */
    rows: readonly TeamComputePoolUsageRow[];
    users: readonly TeamUserUsageRow[];
    teamTokens: number;
    departmentNames: Readonly<Record<string, string>>;
    memberName: (user: TeamUserUsageRow) => string;
}) {
    const { theme } = useUnistyles();
    const colors = lmcColors(theme);
    const [expandedId, setExpandedId] = React.useState<string | null>(null);
    const sectionTitle = { fontSize: 12, fontWeight: '600' as const, color: theme.colors.textSecondary };
    const note = { fontSize: 12, color: theme.colors.textSecondary };
    const requests = (count: number) => `${t('lmc.usage.teamColRequests')} ${count}`;
    const sessions = (count: number) => `${t('orgAccess.usage.sessions')} ${count}`;
    const memberLine = (user: TeamUserUsageRow, testID: string) => (
        <BreakdownLine
            key={user.accountId}
            testID={testID}
            name={memberName(user)}
            detail={[
                `${user.totals.requests} req`,
                sessions(user.totals.sessions),
                formatUsageBytes(userAiTrafficBytes(user)),
            ].join(' · ')}
            tokens={user.totals.totalTokens}
            share={sharePctOf(user.totals.totalTokens, teamTokens)}
        />
    );

    return (
        <View testID="team-pool-usage-view" accessibilityLabel={t('orgAccess.usage.viewByPool')} style={{ gap: 10 }}>
            {rows.map((row) => {
                const expanded = expandedId === row.poolId;
                const members = expanded ? departmentMembers(row, users) : [];
                // Reported, even when empty, by servers that attribute usage to the pool that ran it.
                const executionBased = row.extraAccountIds !== undefined;
                const extraMembers = expanded && row.extraAccountIds ? departmentMembers({ accountIds: row.extraAccountIds }, users) : [];
                const borrowed = row.borrowed && (row.borrowed.totals.totalTokens > 0 || row.borrowed.totals.requests > 0) ? row.borrowed : null;
                const poolShare = (tokens: number) => sharePctOf(tokens, row.totals.totalTokens);
                return (
                    <View
                        key={row.poolId}
                        testID={`team-pool-card-${row.poolId}`}
                        style={{ borderRadius: 12, borderWidth: 1, borderColor: expanded ? colors.brand : colors.border, backgroundColor: theme.colors.surface, overflow: 'hidden' }}
                    >
                        <Pressable
                            testID={`team-pool-toggle-${row.poolId}`}
                            accessibilityRole="button"
                            accessibilityLabel={row.poolName}
                            accessibilityState={{ expanded }}
                            onPress={() => setExpandedId(expanded ? null : row.poolId)}
                            style={{
                                padding: 12,
                                gap: 8,
                                ...(expanded
                                    ? { borderTopLeftRadius: 11, borderTopRightRadius: 11, borderBottomLeftRadius: 0, borderBottomRightRadius: 0 }
                                    : { borderRadius: 11 }),
                            }}
                        >
                            <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', rowGap: 10, columnGap: 12 }}>
                                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexShrink: 1, minWidth: 0 }}>
                                    <SmoothChevron expanded={expanded} mode="forward-down" size={15} color={theme.colors.textSecondary} />
                                    <View style={{ flexShrink: 1, minWidth: 0 }}>
                                        <Text style={{ fontSize: 14, fontWeight: '600', color: theme.colors.text }}>{row.poolName}</Text>
                                        <Text style={note}>
                                            {t('orgAccess.usage.membersActive', { count: row.memberCount, active: row.activeMemberCount })}
                                            {' · '}
                                            {t('orgAccess.pools.machines', { count: row.machineCount })}
                                        </Text>
                                        {row.extraMemberCount || (borrowed && borrowed.totals.totalTokens > 0) ? (
                                            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingTop: 4 }}>
                                                {row.extraMemberCount ? (
                                                    <PoolChip testID={`team-pool-extra-members-${row.poolId}`} tone="accent" icon="person-add-outline" label={t('orgAccess.pools.extraMembers', { count: row.extraMemberCount })} />
                                                ) : null}
                                                {borrowed && borrowed.totals.totalTokens > 0 ? (
                                                    <PoolChip testID={`team-pool-borrowed-${row.poolId}`} tone="warning" icon="swap-horizontal-outline" label={t('orgAccess.usage.borrowedShare', { value: pct(borrowed.sharePct) })} />
                                                ) : null}
                                            </View>
                                        ) : null}
                                    </View>
                                </View>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-start', rowGap: 8, columnGap: 16, maxWidth: '100%', minWidth: 0, flexShrink: 1 }}>
                                    <Metric label={t('lmc.usage.teamColTokens')} value={compactTokens(row.totals.totalTokens)} />
                                    <Metric label={t('orgAccess.usage.share')} value={pct(row.sharePct)} />
                                    <Metric label={t('lmc.usage.teamColRequests')} value={`${row.totals.requests}`} />
                                    <Metric label={t('orgAccess.usage.sessions')} value={`${row.totals.sessions}`} />
                                    <Metric label={t('orgAccess.usage.aiTraffic')} value={formatUsageBytes(row.aiTrafficBytes)} />
                                </View>
                            </View>
                            <View style={{ height: 4, borderRadius: 2, backgroundColor: colors.border, overflow: 'hidden' }}>
                                <View testID={`team-pool-share-${row.poolId}`} style={{ height: 4, width: `${Math.min(100, Math.max(0, row.sharePct))}%`, backgroundColor: colors.brand, borderRadius: 2 }} />
                            </View>
                        </Pressable>
                        <SmoothCollapsible expanded={expanded} unmountWhenCollapsed>
                            <View style={{ paddingHorizontal: 14, paddingBottom: 14, paddingTop: 10, borderTopWidth: 1, borderTopColor: colors.border, gap: 14 }}>
                                <View style={{ flexDirection: 'row', flexWrap: 'wrap', rowGap: 8, columnGap: 16 }}>
                                    <Metric label={t('orgAccess.usage.input')} value={compactTokens(row.totals.input)} />
                                    <Metric label={t('orgAccess.usage.output')} value={compactTokens(row.totals.output)} />
                                    <Metric label={t('orgAccess.usage.cacheRead')} value={compactTokens(row.totals.cacheRead)} />
                                    <Metric label={t('orgAccess.usage.cacheWrite')} value={compactTokens(row.totals.cacheWrite)} />
                                </View>
                                <View style={{ gap: 6 }}>
                                    <Text style={sectionTitle}>{t('orgAccess.usage.boundDepartments')}</Text>
                                    {row.departmentIds.length === 0 ? (
                                        <Text style={note}>{row.isDefault ? t('orgAccess.pools.defaultHint') : t('orgAccess.pools.noDepartments')}</Text>
                                    ) : (
                                        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
                                            {row.departmentIds.map((id) => <PoolChip key={id} icon="people-outline" label={departmentNames[id] ?? id} />)}
                                        </View>
                                    )}
                                </View>
                                <UsageEngineBreakdown engines={row.engines} models={row.models} totalTokens={row.totals.totalTokens} />
                                {borrowed ? (
                                    <View testID={`team-pool-borrowed-section-${row.poolId}`} style={{ gap: 8 }}>
                                        <Text style={sectionTitle}>{`${t('orgAccess.usage.borrowedTitle')} · ${compactTokens(borrowed.totals.totalTokens)} · ${pct(borrowed.sharePct)}`}</Text>
                                        <Text style={note}>{t('orgAccess.usage.borrowedHint')}</Text>
                                        {borrowed.byDepartment.map((dept) => (
                                            <BreakdownLine
                                                key={`${dept.topDeptId}:${dept.deptId}`}
                                                testID={`team-pool-borrowed-dept-${row.poolId}-${dept.deptId}`}
                                                name={borrowedDepartmentName(dept)}
                                                detail={[
                                                    requests(dept.requests),
                                                    sessions(dept.sessions),
                                                    dept.accountCount > 0 ? t('orgAccess.pools.memberCount', { count: dept.accountCount }) : null,
                                                ].filter(Boolean).join(' · ')}
                                                tokens={dept.tokens}
                                                share={poolShare(dept.tokens)}
                                            />
                                        ))}
                                    </View>
                                ) : null}
                                {row.slots && row.slots.length > 0 ? (
                                    <View testID={`team-pool-slots-${row.poolId}`} style={{ gap: 8 }}>
                                        <Text style={sectionTitle}>{t('orgAccess.usage.slotsTitle')}</Text>
                                        <Text style={note}>{t('orgAccess.usage.slotsHint')}</Text>
                                        {row.slots.map((slot) => (
                                            <BreakdownLine
                                                key={slot.machineId}
                                                testID={`team-pool-slot-${slot.machineId}`}
                                                name={[slot.slotLabel, slot.machineName].filter(Boolean).join(' · ')}
                                                detail={[slot.egressLabel, requests(slot.totals.requests), sessions(slot.totals.sessions)].filter(Boolean).join(' · ')}
                                                tokens={slot.totals.totalTokens}
                                                share={poolShare(slot.totals.totalTokens)}
                                            />
                                        ))}
                                    </View>
                                ) : null}
                                <View style={{ gap: 8 }}>
                                    <Text style={sectionTitle}>{executionBased ? t('orgAccess.usage.primaryMembers') : t('orgAccess.usage.members')}</Text>
                                    {executionBased && members.length + extraMembers.length > 0 ? <Text style={note}>{t('orgAccess.usage.memberTotalsHint')}</Text> : null}
                                    {members.length === 0 ? (
                                        <Text style={note}>{t('orgAccess.usage.noMembers')}</Text>
                                    ) : members.map((user) => memberLine(user, `team-pool-member-${user.accountId}`))}
                                </View>
                                {extraMembers.length > 0 ? (
                                    <View testID={`team-pool-extra-section-${row.poolId}`} style={{ gap: 8 }}>
                                        <Text style={sectionTitle}>{t('orgAccess.usage.extraMembers')}</Text>
                                        <Text style={note}>{t('orgAccess.usage.extraMembersHint')}</Text>
                                        {extraMembers.map((user) => memberLine(user, `team-pool-extra-member-${user.accountId}`))}
                                    </View>
                                ) : null}
                            </View>
                        </SmoothCollapsible>
                    </View>
                );
            })}
        </View>
    );
}
