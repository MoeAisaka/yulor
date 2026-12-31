import type { AccountIdentityFields, IdentityFilter } from '@/utils/lmc/accountIdentity';
import { AuthCredentials } from '@/auth/tokenStorage';
import { backoff } from '@/utils/time';
import { getServerUrl } from './serverConfig';
import { getLmcClientId } from './apiSocket';
import { accountRequest, type AccountDepartmentInfo, type ClusterMultiPoolMode } from './apiAccounts';
import type { UsageChannel, UsageRecord } from 'lmc-wire';

export interface UsageDataPoint {
    timestamp: number;
    tokens: Record<string, number>;
    cost: Record<string, number>;
    reportCount: number;
}

export interface UsageQueryParams {
    sessionId?: string;
    startTime?: number; // Unix timestamp in seconds
    endTime?: number;   // Unix timestamp in seconds
    groupBy?: 'hour' | 'day';
}

export interface UsageResponse {
    usage: UsageDataPoint[];
}

/**
 * Query usage data from the server
 */
export async function queryUsage(
    credentials: AuthCredentials,
    params: UsageQueryParams = {}
): Promise<UsageResponse> {
    const API_ENDPOINT = getServerUrl();
    
    return await backoff(async () => {
        const response = await fetch(`${API_ENDPOINT}/v1/usage/query`, {
            method: 'POST',
            headers: {
                'Authorization': `Bearer ${credentials.token}`,
                'Content-Type': 'application/json',
                'X-Happy-Client': getLmcClientId(),
            },
            body: JSON.stringify(params)
        });

        if (!response.ok) {
            if (response.status === 404 && params.sessionId) {
                throw new Error('Session not found');
            }
            throw new Error(`Failed to query usage: ${response.status}`);
        }

        const data = await response.json() as UsageResponse;
        return data;
    });
}

/**
 * Helper function to get usage for a specific time period
 */
export async function getUsageForPeriod(
    credentials: AuthCredentials,
    period: 'today' | '7days' | '30days',
    sessionId?: string
): Promise<UsageResponse> {
    const now = Math.floor(Date.now() / 1000);
    const oneDaySeconds = 24 * 60 * 60;
    
    let startTime: number;
    let groupBy: 'hour' | 'day';
    
    switch (period) {
        case 'today':
            // Start of today (local timezone)
            const today = new Date();
            today.setHours(0, 0, 0, 0);
            startTime = Math.floor(today.getTime() / 1000);
            groupBy = 'hour';
            break;
        case '7days':
            startTime = now - (7 * oneDaySeconds);
            groupBy = 'day';
            break;
        case '30days':
            startTime = now - (30 * oneDaySeconds);
            groupBy = 'day';
            break;
    }
    
    return queryUsage(credentials, {
        sessionId,
        startTime,
        endTime: now,
        groupBy
    });
}

/**
 * Calculate total tokens and cost from usage data
 */
export function calculateTotals(usage: UsageDataPoint[]): {
    totalTokens: number;
    totalCost: number;
    tokensByModel: Record<string, number>;
    costByModel: Record<string, number>;
} {
    const result = {
        totalTokens: 0,
        totalCost: 0,
        tokensByModel: {} as Record<string, number>,
        costByModel: {} as Record<string, number>
    };
    
    for (const dataPoint of usage) {
        // Sum tokens
        for (const [model, tokens] of Object.entries(dataPoint.tokens)) {
            if (typeof tokens === 'number') {
                result.totalTokens += tokens;
                result.tokensByModel[model] = (result.tokensByModel[model] || 0) + tokens;
            }
        }
        
        // Sum costs
        for (const [model, cost] of Object.entries(dataPoint.cost)) {
            if (typeof cost === 'number') {
                result.totalCost += cost;
                result.costByModel[model] = (result.costByModel[model] || 0) + cost;
            }
        }
    }
    
    return result;
}


/** A compute pool as the usage endpoints name it. */
export interface UsagePoolRef {
    id: string;
    name: string;
    isDefault: boolean;
}

/** Team-scope extras of `POST /v2/usage/query`; absent on older servers and in the `mine` scope. */
export interface UsageQueryResult {
    records: UsageRecord[];
    nextCursor?: string | null;
    snapshotAt: number;
    collectedSince?: number | null;
    sessionAccounts?: Record<string, string>;
    machinePools?: Record<string, { poolId: string; poolName: string }>;
    pools?: UsagePoolRef[];
}

export interface TeamUserUsageRow extends AccountIdentityFields {
    accountId: string;
    username: string;
    adminNote?: string;
    /** First/last name fallback when there is no admin note. */
    displayName?: string;
    dingtalkBound?: boolean;
    /** Effective DingTalk department; null when unassigned, absent on older servers. */
    department?: AccountDepartmentInfo | null;
    /** The pool this account's sessions are scheduled in, and what decided it; absent on older servers. */
    computePool?: {
        id: string;
        name: string;
        isDefault: boolean;
        source: 'admin' | 'override' | 'department' | 'default';
        /** Pools granted besides this primary one; absent when there are none. */
        extraPoolIds?: string[];
        multiPoolMode?: ClusterMultiPoolMode;
    };
    role: 'admin' | 'executive' | 'co_admin' | 'member';
    enabled: boolean;
    totals: {
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        totalTokens: number;
        requests: number;
        sessions: number;
    };
    engines: Record<string, { tokens: number; requests: number }>;
    /** Per-channel totals; absent on older servers. */
    channels?: Record<UsageChannel, { tokens: number; requests: number }>;
    models: Array<{ model: string; engine: string; tokens: number; requests: number }>;
    hourlyActivity: Array<{ hour: number; requests: number; tokens: number }>;
    frequency: {
        requestsPerHour: number;
        peakRequestsPerHour: number;
        requestsLastHour: number;
    };
    memory: {
        activeSessions: number;
        liveMemoryBytes: number;
        peakMemoryBytes: number;
    };
    traffic: {
        aiUpBytes?: number;
        aiDownBytes?: number;
        aiTotalBytes?: number;
        aiByProvider?: Record<string, { up: number; down: number }>;
        estimatedAiUpBytes?: number;
        estimatedAiDownBytes?: number;
        estimatedAiBytes?: number;
        effectiveAiUpBytes?: number;
        effectiveAiDownBytes?: number;
        effectiveAiBytes?: number;
        aiSource?: 'measured' | 'hybrid' | 'estimated' | 'none';
        syncRxBytes?: number;
        syncTxBytes?: number;
        rxBytes: number;
        txBytes: number;
        attachmentBytes: number;
        totalBytes: number;
    };
}

export interface TeamSubDepartmentUsageRow {
    deptId: string;
    name: string;
    deptPath: string;
    memberCount: number;
    activeMemberCount: number;
    totals: TeamUserUsageRow['totals'];
    aiTrafficBytes: number;
    /** 0..100 with one decimal, of the whole team. */
    sharePct: number;
    accountIds: string[];
}

/** One top-level department; every account is counted in exactly one row, so the rows add up to the team. */
export interface TeamDepartmentUsageRow {
    /** `__unassigned__` for accounts without a department. */
    deptId: string;
    name: string;
    isUnassigned?: boolean;
    memberCount: number;
    activeMemberCount: number;
    totals: TeamUserUsageRow['totals'];
    engines: Record<string, { tokens: number; requests: number }>;
    /** Per-channel totals; absent on older servers. */
    channels?: Record<UsageChannel, { tokens: number; requests: number }>;
    models: Array<{ model: string; engine: string; tokens: number; requests: number }>;
    aiTrafficBytes: number;
    sharePct: number;
    subDepartments: TeamSubDepartmentUsageRow[];
    accountIds: string[];
    /** Optional usage from active org members who used a whitelisted group bot without a team account. */
    guestTotals?: TeamUserUsageRow['totals'];
}

/** What one department's members spent on a pool that is not their primary one. */
export interface TeamComputePoolBorrowedDepartmentRow {
    deptId: string;
    deptName: string;
    topDeptId: string;
    topDeptName: string;
    tokens: number;
    requests: number;
    sessions: number;
    accountCount: number;
}

/** What one host of a pool actually served. */
export interface TeamComputePoolSlotUsageRow {
    machineId: string;
    machineName: string;
    slotLabel?: string;
    egressLabel?: string;
    totals: TeamUserUsageRow['totals'];
    engines: Record<string, { tokens: number; requests: number }>;
}

/**
 * Usage of one compute pool. Headcount puts every account in exactly one (primary) pool; newer
 * servers attribute tokens to the pool that ran them, older ones to the member's own pool.
 */
export interface TeamComputePoolUsageRow {
    poolId: string;
    poolName: string;
    isDefault: boolean;
    allowFallbackToDefault: boolean;
    departmentIds: string[];
    machineCount: number;
    memberCount: number;
    activeMemberCount: number;
    totals: TeamUserUsageRow['totals'];
    engines: Record<string, { tokens: number; requests: number }>;
    channels?: Record<UsageChannel, { tokens: number; requests: number }>;
    models: Array<{ model: string; engine: string; tokens: number; requests: number }>;
    aiTrafficBytes: number;
    /** 0..100 with one decimal, of the whole team. */
    sharePct: number;
    accountIds: string[];
    /** Members of other pools who are also authorized here. Absent on older servers, like everything below. */
    extraMemberCount?: number;
    extraAccountIds?: string[];
    /** Part of `totals` started by members whose primary pool is elsewhere; absent when there is none. */
    borrowed?: {
        totals: TeamUserUsageRow['totals'];
        /** 0..100 with one decimal, of this pool. */
        sharePct: number;
        byDepartment: TeamComputePoolBorrowedDepartmentRow[];
    };
    slots?: TeamComputePoolSlotUsageRow[];
}

export interface TeamUsageBreakdownResponse {
    users: TeamUserUsageRow[];
    /** Top-level department rollup. Older servers omit it; the client then derives it from `users`. */
    departments?: TeamDepartmentUsageRow[];
    /** Compute pool rollup, idle pools included. Absent on older servers. */
    computePools?: TeamComputePoolUsageRow[];
    range: { start: number; end: number };
    generatedAt: number;
    truncated?: boolean;
    /** People and digital staff apart, over the whole range whatever the filter. Absent on older servers. */
    identityBreakdown?: unknown;
}

export async function fetchTeamUsageBreakdown(
    start: number,
    end: number,
    identityFilter: IdentityFilter = 'all',
): Promise<TeamUsageBreakdownResponse> {
    return accountRequest<TeamUsageBreakdownResponse>('/v2/usage/team-breakdown', {
        method: 'POST',
        body: JSON.stringify({
            start,
            end,
            tzOffsetMinutes: new Date().getTimezoneOffset(),
            // Left out when it filters nothing, so a server without it sees the request it knows.
            ...(identityFilter !== 'all' ? { identityFilter } : {}),
        }),
    });
}

export interface MachineDispatchSession {
    sessionId: string;
    accountId: string;
    username: string;
    adminNote?: string;
    engine: string;
    model?: string | null;
    active: boolean;
    thinking: boolean;
    shared: boolean;
    dispatchMode?: 'cluster' | 'pinned' | 'owner';
    startedAt: number;
    lastActivityAt: number;
    liveMemoryBytes: number;
}

export interface MachineDispatchMachine {
    machineId: string;
    machineName: string;
    online: boolean;
    platform?: string | null;
    deviceRole: 'shared' | 'work' | 'personal';
    clusterMode?: 'cluster' | 'pinned';
    /** Compute pool of the host; absent on older servers. */
    poolId?: string;
    poolName?: string;
    concurrency: {
        activeTotal: number;
        activeOwner: number;
        activeShared: number;
        running: number;
        /** 0 = unlimited. */
        maxMachineTotal: number;
        maxSharedAccount: number;
        maxOwner: number;
    };
    sessions: MachineDispatchSession[];
    heatmap: Array<{ slot: number; label: string; sessions: number; requests: number; tokens: number }>;
    totals: { sessions: number; requests: number; tokens: number };
}

export interface MachineDispatchResponse {
    range: { start: number; end: number };
    granularity: 'hour' | 'day';
    slotLabels: string[];
    machines: MachineDispatchMachine[];
    pools?: UsagePoolRef[];
    generatedAt: number;
}

/** Admin / co-admin only. Older servers answer 403/404; callers treat that as "not available". */
export async function fetchMachineDispatchMetrics(
    start: number,
    end: number,
    tzOffsetMinutes: number = new Date().getTimezoneOffset(),
): Promise<MachineDispatchResponse> {
    return accountRequest<MachineDispatchResponse>('/v2/usage/machine-dispatch', {
        method: 'POST',
        body: JSON.stringify({ start, end, tzOffsetMinutes }),
    });
}

export type MemberWeeklyQuotaEngineId = 'gemini' | 'claude' | 'codex';
export type MemberWeeklyQuotaStatus = 'plenty' | 'steady' | 'tight';

export interface MemberWeeklyQuotaEngine {
    engine: MemberWeeklyQuotaEngineId;
    remainingPct: number;
    status: MemberWeeklyQuotaStatus;
    nextResetAt: number | null;
}

export interface MemberWeeklyQuotaSummary {
    overallStatus: MemberWeeklyQuotaStatus;
    engines: MemberWeeklyQuotaEngine[];
    updatedAt: number;
}

export interface MemberResourceCardResponse {
    windowHours: number;
    range: { start: number; end: number };
    tokens: {
        total: number;
        input: number;
        output: number;
        cacheRead: number;
        cacheWrite: number;
        requests: number;
    };
    concurrency: {
        running: number;
        residentSessions: number;
        onlineSessions: number;
    };
    traffic: {
        totalBytes: number;
        aiBytes: number;
        syncBytes: number;
        attachmentBytes: number;
        aiSource: 'measured' | 'hybrid' | 'estimated' | 'none';
    };
    memory: {
        liveBytes: number;
        peakBytes: number;
    };
    weeklyQuota?: MemberWeeklyQuotaSummary;
    generatedAt: number;
    truncated?: boolean;
}

export async function fetchMyResourceCard(force = false): Promise<MemberResourceCardResponse> {
    return accountRequest<MemberResourceCardResponse>(
        force ? '/v2/usage/me-resource-card?force=1' : '/v2/usage/me-resource-card',
    );
}

export interface UsageOverviewMetricsResponse {
    scope: 'mine' | 'team';
    range: { start: number; end: number };
    concurrency: {
        running: number;
        activeSessions: number;
        totalSessions: number;
        onlineSessions: number;
    };
    memory: {
        liveBytes: number;
    };
    traffic: {
        aiUpBytes: number;
        aiDownBytes: number;
        aiTotalBytes: number;
        syncBytes: number;
        measuredAiHours: number[];
    };
    generatedAt: number;
    identityBreakdown?: unknown;
}

export async function fetchUsageOverviewMetrics(
    start: number,
    end: number,
    scope: 'mine' | 'team' = 'mine',
    identityFilter: IdentityFilter = 'all',
): Promise<UsageOverviewMetricsResponse> {
    return accountRequest<UsageOverviewMetricsResponse>('/v2/usage/overview-metrics', {
        method: 'POST',
        body: JSON.stringify({
            start,
            end,
            ...(scope === 'team' ? { scope: 'team' } : {}),
            ...(scope === 'team' && identityFilter !== 'all' ? { identityFilter } : {}),
        }),
    });
}
