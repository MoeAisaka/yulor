/**
 * Compute-pool usage for the team dashboard: member lists, department names and the two
 * CSV exports. The server's rollup is the authority; nothing here re-counts it.
 */
import type { TeamComputePoolUsageRow, TeamUserUsageRow } from '@/sync/apiUsage';
import { DEFAULT_CLUSTER_POOL_ID, clusterPoolLabel } from './clusterPools';
import {
    TOTAL_KEYS,
    dayStamp,
    emptyUsageTotals,
    engineSummary,
    num,
    sharePctOf,
    toCsv,
    totalsCells,
    userAiTrafficBytes,
    type DepartmentCsvLabels,
} from './departmentUsage';

/** The server's rows with every container present and the default pool named in the reader's language. */
export function resolvePoolRows(rows: readonly TeamComputePoolUsageRow[] | null | undefined, defaultLabel: string): TeamComputePoolUsageRow[] {
    return (rows ?? []).map((row) => ({
        ...row,
        poolName: clusterPoolLabel({ id: row.poolId, name: row.poolName }, defaultLabel),
        totals: { ...emptyUsageTotals(), ...row.totals },
        engines: row.engines ?? {},
        models: row.models ?? [],
        departmentIds: row.departmentIds ?? [],
        accountIds: row.accountIds ?? [],
        ...(row.borrowed ? {
            borrowed: {
                ...row.borrowed,
                totals: { ...emptyUsageTotals(), ...row.borrowed.totals },
                sharePct: num(row.borrowed.sharePct),
                byDepartment: row.borrowed.byDepartment ?? [],
            },
        } : {}),
        ...(row.slots ? { slots: row.slots.map((slot) => ({ ...slot, totals: { ...emptyUsageTotals(), ...slot.totals }, engines: slot.engines ?? {} })) } : {}),
    }));
}

/** Department names by id: the synced tree where known, else what the member rows carry. */
export function departmentNameIndex(
    users: readonly TeamUserUsageRow[],
    known?: Readonly<Record<string, string>>,
): Record<string, string> {
    const out: Record<string, string> = {};
    for (const { department } of users) {
        if (!department) continue;
        if (department.topDeptId && department.topDeptName) out[department.topDeptId] = department.topDeptName;
        if (department.leafDeptId && (department.deptPath || department.leafDeptName)) {
            out[department.leafDeptId] = department.deptPath || department.leafDeptName;
        }
    }
    return { ...out, ...known };
}

export type PoolCsvLabels = DepartmentCsvLabels & { pool: string; hosts: string; departments: string };

/** One line per pool, closed by the team total. */
export function buildPoolSummaryCsv(
    rows: readonly TeamComputePoolUsageRow[],
    labels: PoolCsvLabels,
    departmentNames: Readonly<Record<string, string>>,
): string {
    const team = emptyUsageTotals();
    for (const row of rows) for (const key of TOTAL_KEYS) team[key] += num(row.totals[key]);
    const sum = (read: (row: TeamComputePoolUsageRow) => number) => rows.reduce((total, row) => total + num(read(row)), 0);
    return toCsv([
        [
            labels.pool, labels.departments, labels.hosts, labels.members, labels.activeMembers,
            labels.totalTokens, labels.input, labels.output, labels.cacheRead, labels.cacheWrite, labels.requests, labels.sessions,
            labels.aiTrafficBytes, labels.sharePct, labels.engines,
        ],
        ...rows.map((row) => [
            row.poolName, row.departmentIds.map((id) => departmentNames[id] ?? id).join(' | '), row.machineCount, row.memberCount, row.activeMemberCount,
            ...totalsCells(row.totals), Math.round(num(row.aiTrafficBytes)), num(row.sharePct).toFixed(1), engineSummary(row.engines),
        ]),
        [
            labels.total, '', sum((row) => row.machineCount), sum((row) => row.memberCount), sum((row) => row.activeMemberCount),
            ...totalsCells(team), Math.round(sum((row) => row.aiTrafficBytes)), sum((row) => row.sharePct).toFixed(1), '',
        ],
    ]);
}

/** One line per member, grouped by pool in the order on screen and heaviest first. */
export function buildPoolMemberCsv(
    rows: readonly TeamComputePoolUsageRow[],
    users: readonly TeamUserUsageRow[],
    labels: PoolCsvLabels,
    options: { defaultLabel: string; displayName: (user: TeamUserUsageRow) => string; roleLabel: (role: TeamUserUsageRow['role']) => string },
): string {
    const order = new Map(rows.map((row, index) => [row.poolId, index]));
    const names = new Map(rows.map((row) => [row.poolId, row.poolName]));
    const poolByAccount = new Map(rows.flatMap((row) => row.accountIds.map((id) => [id, row.poolId] as const)));
    const teamTokens = users.reduce((total, user) => total + num(user.totals?.totalTokens), 0);
    const lines = users.map((user) => {
        const poolId = poolByAccount.get(user.accountId) ?? user.computePool?.id ?? DEFAULT_CLUSTER_POOL_ID;
        const name = names.get(poolId) ?? clusterPoolLabel({ id: poolId, name: user.computePool?.name ?? poolId }, options.defaultLabel);
        return { user, name, rank: order.get(poolId) ?? rows.length };
    }).sort((a, b) => a.rank - b.rank
        || a.name.localeCompare(b.name)
        || num(b.user.totals?.totalTokens) - num(a.user.totals?.totalTokens));
    return toCsv([
        [
            labels.pool, labels.path, labels.member, labels.username, labels.role, labels.status,
            labels.totalTokens, labels.input, labels.output, labels.cacheRead, labels.cacheWrite, labels.requests, labels.sessions,
            labels.aiTrafficBytes, labels.sharePct, labels.engines,
        ],
        ...lines.map(({ user, name }) => [
            name, user.department?.deptPath ?? '', options.displayName(user), user.username, options.roleLabel(user.role),
            user.enabled ? labels.enabled : labels.disabled,
            ...totalsCells({ ...emptyUsageTotals(), ...user.totals }),
            Math.round(userAiTrafficBytes(user)), sharePctOf(num(user.totals?.totalTokens), teamTokens).toFixed(1), engineSummary(user.engines ?? {}),
        ]),
    ]);
}

/** `yulor-pool-summary-20261201-20261217.csv`; the range end is exclusive. */
export function poolCsvFilename(kind: 'summary' | 'members', range: { start: number; end: number }): string {
    return `yulor-pool-${kind}-${dayStamp(range.start)}-${dayStamp(Math.max(range.start, range.end - 2))}.csv`;
}
