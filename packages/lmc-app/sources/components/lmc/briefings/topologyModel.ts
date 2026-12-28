/** Pure rules behind the architecture board: which layer a machine stands on, and where the lines run. */
import type { ExecutiveInfraServer, ExecutiveTopologySummary } from '@/sync/apiBriefings';

export type NodeRole = NonNullable<ExecutiveInfraServer['nodeRole']>;

/** The configured role, or a sensible guess for a ledger written before there was one. */
export function nodeRoleOf(server: Pick<ExecutiveInfraServer, 'nodeRole' | 'services' | 'machineId' | 'egressLabel'>): NodeRole {
    if (server.nodeRole === 'gateway' || server.nodeRole === 'agent' || server.nodeRole === 'intranet') return server.nodeRole;
    if (server.services?.length) return 'gateway';
    return server.machineId || server.egressLabel ? 'agent' : 'intranet';
}

export function groupServers(servers: readonly ExecutiveInfraServer[]): Record<NodeRole, ExecutiveInfraServer[]> {
    const groups: Record<NodeRole, ExecutiveInfraServer[]> = { gateway: [], agent: [], intranet: [] };
    for (const server of servers) groups[nodeRoleOf(server)].push(server);
    return groups;
}

export const MAX_TILES = 48;

/** Seats of one department, active ones first. A very large one says how many are left out. */
export function workstationTiles(group: { total: number; active: number }, limit = MAX_TILES): { active: number; idle: number; hidden: number } {
    const total = Math.max(0, Math.floor(group.total));
    const active = Math.min(total, Math.max(0, Math.floor(group.active)));
    const shown = Math.min(total, limit);
    // A cut group keeps its proportion, and never loses its only active seat.
    const lit = total <= limit ? active : Math.min(shown, active === 0 ? 0 : Math.max(1, Math.round((active / total) * shown)));
    return { active: lit, idle: shown - lit, hidden: total - shown };
}

export function hasTopology(summary: ExecutiveTopologySummary | null | undefined): summary is ExecutiveTopologySummary {
    return Boolean(summary && summary.workstationGroups.length > 0);
}

export function agentColumns(width: number, count: number): number {
    const most = width >= 1000 ? 5 : width >= 800 ? 4 : width >= 640 ? 3 : 1;
    return Math.max(1, Math.min(most, count));
}

/** The middle of each column in a centred row. */
export function columnCenters(width: number, count: number, columnWidth: number, gap: number): number[] {
    const used = count * columnWidth + (count - 1) * gap;
    const start = (width - used) / 2;
    return Array.from({ length: count }, (_, index) => Math.round(start + index * (columnWidth + gap) + columnWidth / 2));
}

/** Down from each upper node, along a shared line, down to each lower one. */
export function connectorPath(from: readonly number[], to: readonly number[], height: number): string {
    if (from.length === 0 || to.length === 0) return '';
    const middle = Math.round(height / 2);
    const xs = [...from, ...to];
    const [left, right] = [Math.min(...xs), Math.max(...xs)];
    return [
        ...from.map((x) => `M${x} 0V${middle}`),
        ...(right > left ? [`M${left} ${middle}H${right}`] : []),
        ...to.map((x) => `M${x} ${middle}V${height}`),
    ].join('');
}

/** The server may say "active" along with the days; the sentence here already does. */
export function activeWindow(label: string | null | undefined, zh: boolean): string {
    return label?.replace(/\s*(?:活跃|active)\s*$/i, '').trim() || (zh ? '近 7 天' : 'last 7 days');
}

/** Members without a department are one group on the board, and no department in the usage summary. */
export const usageDepartmentOf = (groupId: string): string | null => (groupId === 'other' ? null : groupId);
