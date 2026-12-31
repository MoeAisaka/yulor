import { createHash } from 'node:crypto';
import { quotaHistoryHandler, quotaHistoryRoutes } from './quotaHistory';
import { resolveMemberWeeklyQuotaForAccount, type MemberWeeklyQuotaSummary } from './memberWeeklyQuota';
import { honorStore } from '@/lmc/honors/store';
import { loadAccountAudienceContext } from '@/lmc/marketplace/audienceContext';
import { indexIdentities, identityKind, mayInspectIdentity, type IdentityAccount, type IdentityFilter } from '@/lmc/specialists/identity';
import { identityUsage } from '@/lmc/specialists/usage';
import { SPECIALIST_SERVICE_USERNAME_PREFIX, withHumanAccountWhere } from '@/lmc/specialists/serviceAccount';
import { externalUsageStore, type ExternalAnalyticsBucket } from '@/lmc/leaderboard/externalUsageStore';
import { z } from 'zod';
import { USAGE_CHANNELS, UsageRecordSchema, usageTotal, type UsageChannel, type UsageRecord } from 'lmc-wire';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import type { Fastify } from './types';
import type { ClientConnection } from '@/app/events/eventRouter';
import {
    AI_TRAFFIC_PROVIDERS,
    getLiveSessionRuntimeState,
    getUserTelemetrySnapshot,
    queryAccountTrafficRange,
    recordAccountAiTraffic,
} from '@/lmc/access/userTelemetry';
import { memberPolicyStore } from '@/lmc/access/memberPolicies';
import { isConfidentialSession, isConfidentialSessionTag } from '@/lmc/access/confidentialSession';
import { resolveAccountDepartments, type AccountDepartmentInfo } from '@/lmc/access/dingtalk/departments';
import { getActiveBotTurnAttribution, getActiveBotTurnChannel } from '@/lmc/access/dingtalk/botTurnAttribution';
import { parseRuntimeScope } from '@/lmc/access/runtimeScope';
import { loadFleetLiveConcurrency } from '@/lmc/hostPoolPeers';
import { lmcAuth } from '@/lmc/auth';
import { decryptResourceJson } from '@/lmc/access/resourceCrypto';
import { machineRoleStore, resolveEffectiveMachineRole, type MachineDeviceRole } from '@/lmc/access/machineRoles';
import { clusterStore, type ClusterMultiPoolMode, type ClusterPoolView, type MachineClusterMode } from '@/lmc/access/clusterStore';
import {
    resolvePoolAccessFromDepartment,
    resolvePoolAttributionFromDepartment,
    type ClusterPoolAttributionSource,
} from '@/lmc/access/clusterPools';
import { loadClusterNodes, type ClusterNode } from '@/lmc/access/clusterRuntime';

const USAGE_POOL_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const FALLBACK_DEFAULT_POOL_ID = 'default';
const FALLBACK_DEFAULT_POOL_NAME = '通用算力池';
const safeListClusterPools = (): ClusterPoolView[] =>
    typeof clusterStore?.listPools === 'function'
        ? clusterStore.listPools()
        : [{ id: FALLBACK_DEFAULT_POOL_ID, name: FALLBACK_DEFAULT_POOL_NAME, isDefault: true, departmentIds: [], allowFallbackToDefault: false, updatedAt: null }];
const safeGetMachinePoolId = (machineId: string): string =>
    typeof clusterStore?.getMachinePoolId === 'function' ? clusterStore.getMachinePoolId(machineId) : FALLBACK_DEFAULT_POOL_ID;
const safeListMachinePoolIds = (): Record<string, string> =>
    typeof clusterStore?.listMachinePoolIds === 'function' ? clusterStore.listMachinePoolIds() : {};
const safeDepartmentPoolIndex = (): Map<string, string> =>
    typeof clusterStore?.departmentPoolIndex === 'function' ? clusterStore.departmentPoolIndex() : new Map();

export function mergeUsage(previous: UsageRecord, incoming: UsageRecord): UsageRecord {
    // Codex records are immutable cumulative deltas; replay may have a different
    // local baseline. Claude fragments refine the same provider request.
    if (previous.engine !== 'claude') return previous;
    return { ...previous, tokens: {
        input: Math.max(previous.tokens.input, incoming.tokens.input),
        output: Math.max(previous.tokens.output, incoming.tokens.output),
        cacheRead: Math.max(previous.tokens.cacheRead, incoming.tokens.cacheRead),
        cacheWrite: Math.max(previous.tokens.cacheWrite, incoming.tokens.cacheWrite),
    } };
}

export type UsageAttribution = NonNullable<PrismaJson.UsageReportData['attribution']>;

const attributionText = (value: unknown, max: number): string | null =>
    typeof value === 'string' && value.length > 0 && value.length <= max && !/[\u0000-\u001f\u007f]/.test(value) ? value : null;

/**
 * Bounded, validated copy of a speaker attribution, from the live tracker or from stored JSON.
 * Null for anything that does not name a speaker; a malformed department reads as "no department".
 */
export function sanitizeUsageAttribution(raw: unknown): UsageAttribution | null {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const input = raw as Record<string, unknown>;
    const speakerStaffId = attributionText(input.speakerStaffId, 128);
    if (!speakerStaffId) return null;
    const speakerAccountId = typeof input.speakerAccountId === 'string' && /^[A-Za-z0-9_-]{1,191}$/.test(input.speakerAccountId) ? input.speakerAccountId : null;
    const speakerName = attributionText(input.speakerName, 64);
    let department: UsageAttribution['department'] = null;
    const dept = input.department && typeof input.department === 'object' && !Array.isArray(input.department) ? input.department as Record<string, unknown> : null;
    if (dept) {
        const primaryDeptId = attributionText(dept.primaryDeptId, 64);
        const topDeptId = attributionText(dept.topDeptId, 64);
        const leafDeptId = attributionText(dept.leafDeptId, 64);
        const topDeptName = attributionText(dept.topDeptName, 128);
        const leafDeptName = attributionText(dept.leafDeptName, 128);
        const deptPath = attributionText(dept.deptPath, 512);
        if (primaryDeptId && topDeptId && leafDeptId && topDeptName && leafDeptName && deptPath) {
            const ancestorIds = Array.isArray(dept.ancestorIds)
                ? dept.ancestorIds.filter((id): id is string => attributionText(id, 64) !== null).slice(0, 32)
                : [];
            department = { primaryDeptId, topDeptId, topDeptName, leafDeptId, leafDeptName, deptPath, ancestorIds, ...(dept.overridden === true ? { overridden: true } : {}) };
        }
    }
    return { ...(speakerAccountId ? { speakerAccountId } : {}), speakerStaffId, ...(speakerName ? { speakerName } : {}), department };
}

const isUsageChannel = (value: unknown): value is UsageChannel =>
    typeof value === 'string' && (USAGE_CHANNELS as readonly string[]).includes(value);

/**
 * Channel of a stored usage report: the one decided when it was stored, else (older reports) a group
 * robot turn when a speaker was recorded, else the web.
 */
export function resolveStoredUsageChannel(data: unknown): UsageChannel {
    const stored = data && typeof data === 'object' ? data as { channel?: unknown; attribution?: unknown } : null;
    if (isUsageChannel(stored?.channel)) return stored.channel;
    return stored?.attribution ? 'dingtalk_group' : 'yulor_web';
}

const emptyChannelUsage = (): Record<UsageChannel, { tokens: number; requests: number }> => ({
    yulor_web: { tokens: 0, requests: 0 },
    dingtalk_dm: { tokens: 0, requests: 0 },
    dingtalk_group: { tokens: 0, requests: 0 },
});

function addChannelUsage(
    into: Record<UsageChannel, { tokens: number; requests: number }>,
    from: Partial<Record<UsageChannel, { tokens: number; requests: number }>> | undefined,
): void {
    if (!from) return;
    for (const channel of USAGE_CHANNELS) {
        const value = from[channel];
        if (!value) continue;
        into[channel].tokens += value.tokens;
        into[channel].requests += value.requests;
    }
}

export function usageAnalyticsHandler(userId: string, connection: ClientConnection) {
    quotaHistoryHandler(userId, connection);
    connection.socket.on('usage-report-v2', async (body: unknown, callback?: (r: { success: boolean }) => void) => {
        const parsed = UsageRecordSchema.safeParse(body);
        if (!parsed.success || connection.connectionType !== 'session-scoped'
            || connection.socket.data?.authKind === 'web'
            || parsed.data.sessionId !== connection.sessionId
            || parsed.data.occurredAt > Date.now() + 300_000 || parsed.data.occurredAt < 946684800000) {
            callback?.({ success: false }); return;
        }
        try {
            // The channel is decided here, never by the reporting client.
            const { channel: _clientChannel, ...incoming } = parsed.data;
            const owned = await db.session.findFirst({ where: { id: incoming.sessionId, accountId: userId }, select: { id: true } });
            if (!owned) { callback?.({ success: false }); return; }
            // Allow usage reports from both owned machines and authorized shared-device runs.
            // A service session has no machine grant of its own. Its authenticated
            // runtime token binds both ids; never infer this from the report body.
            const scope = parseRuntimeScope(connection.socket.data?.runtimeScope);
            if (scope?.specialistService && (scope.sessionId !== incoming.sessionId || scope.machineId !== incoming.machineId)) {
                callback?.({ success: false }); return;
            }
            let machineAllowed = scope?.specialistService === true || Boolean(await db.machine.findFirst({
                where: { id: incoming.machineId, accountId: userId }, select: { id: true },
            }));
            if (!machineAllowed) {
                const sharedRun = await db.lmcDeviceRun.findFirst({
                    where: { sessionId: incoming.sessionId, accountId: userId, machineId: incoming.machineId },
                    select: { sessionId: true },
                });
                machineAllowed = Boolean(sharedRun);
            }
            if (!machineAllowed) {
                const machinePolicy = await db.lmcResourcePolicy.findUnique({
                    where: { kind_resourceId: { kind: 'machine', resourceId: incoming.machineId } },
                    include: { grants: { where: { accountId: userId } } },
                });
                const grantedActions = Array.isArray(machinePolicy?.grants[0]?.actions)
                    ? (machinePolicy!.grants[0].actions as unknown[]).filter((a): a is string => typeof a === 'string')
                    : [];
                machineAllowed = grantedActions.some((a) => a === 'execute' || a.startsWith('execute:'));
            }
            if (!machineAllowed) { callback?.({ success: false }); return; }
            await inTx(async tx => {
                const identity = { accountId: userId, sessionId: incoming.sessionId, key: incoming.key };
                const previous = await tx.usageReport.findUnique({ where: { accountId_sessionId_key: identity } });
                const merged: UsageRecord = previous?.data.detail ? mergeUsage(previous.data.detail, incoming) : incoming;
                const { channel: _storedChannel, ...detail } = merged;
                if (previous?.data.detail && JSON.stringify(previous.data.detail) === JSON.stringify(detail)) return;
                // Shared robot session: this usage belongs to whoever is speaking in the current turn (or the
                // one that just ended), not to the hosting account. A report keeps the speaker it first got.
                const attribution = sanitizeUsageAttribution(previous?.data.attribution)
                    ?? sanitizeUsageAttribution(getActiveBotTurnAttribution(incoming.sessionId));
                // Decided once per report, like the speaker: a robot turn running now (or just ended), a
                // recorded speaker (only group turns have one), a group robot credential, else the web.
                const channel: UsageChannel = isUsageChannel(previous?.data.channel) ? previous.data.channel
                    : getActiveBotTurnChannel(incoming.sessionId)
                    ?? (attribution ? 'dingtalk_group'
                        : parseRuntimeScope(connection.socket.data?.runtimeScope)?.botMode === 'group' ? 'dingtalk_group'
                        : 'yulor_web');
                const data: PrismaJson.UsageReportData = { detail, tokens: { total: usageTotal(detail.tokens),
                    input: detail.tokens.input, output: detail.tokens.output,
                    cache_read: detail.tokens.cacheRead, cache_creation: detail.tokens.cacheWrite }, cost: { total: 0 },
                    channel, ...(attribution ? { attribution } : {}) };
                if (previous) await tx.usageReport.update({ where: { id: previous.id }, data: { data } });
                else await tx.usageReport.create({ data: { ...identity, data, createdAt: new Date(detail.occurredAt) } });
            });
            callback?.({ success: true });
        } catch { callback?.({ success: false }); }
    });
}

export interface TeamUserUsageRow {
    identityKind?: 'human' | 'specialist';
    specialistId?: string | null;
    badgeNumber?: number | null;
    ownerDisplayName?: string | null;
    totalCost?: number;
    accountId: string;
    username: string;
    adminNote?: string;
    displayName?: string;
    dingtalkBound?: boolean;
    /** Effective DingTalk department (admin override first, then the synced one); null when unassigned. */
    department?: AccountDepartmentInfo | null;
    /** Effective compute pool attribution for this account (primary pool + optional admin-granted extra pools). */
    computePool?: {
        id: string;
        name: string;
        isDefault: boolean;
        source: ClusterPoolAttributionSource;
        extraPoolIds?: string[];
        multiPoolMode?: ClusterMultiPoolMode;
    };
    role: string;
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
    /** Usage by the channel each turn came through (web/app, robot single chat, robot group chat). */
    channels: Record<UsageChannel, { tokens: number; requests: number }>;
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
        /** Real measured outbound AI provider traffic in [start, end). */
        aiUpBytes: number;
        aiDownBytes: number;
        aiTotalBytes: number;
        aiByProvider: Record<string, { up: number; down: number }>;
        /** Token-calibrated outbound estimate for unmeasured historical hours in [start, end). */
        estimatedAiUpBytes: number;
        estimatedAiDownBytes: number;
        estimatedAiBytes: number;
        /** Effective AI outbound bytes = measured hours + unmeasured historical hour estimates (zero attachment mixing). */
        effectiveAiUpBytes: number;
        effectiveAiDownBytes: number;
        effectiveAiBytes: number;
        aiSource: 'measured' | 'hybrid' | 'estimated' | 'none';
        /** Persistent Yulor center message sync traffic in [start, end). */
        syncRxBytes: number;
        syncTxBytes: number;
        /** Static uploaded/published file asset bytes in [start, end) — kept separate from network traffic. */
        attachmentBytes: number;
        /** Backward-compatible summary aliases (network traffic only; attachments excluded). */
        rxBytes: number;
        txBytes: number;
        totalBytes: number;
    };
}

export const UNASSIGNED_DEPARTMENT_ID = '__unassigned__';
export const UNASSIGNED_DEPARTMENT_NAME = '未分配部门';

export interface TeamDepartmentUsageRow {
    /** '__unassigned__' for unbound/no-dept accounts */
    deptId: string;
    /** topDeptName or '未分配部门' */
    name: string;
    isUnassigned?: boolean;
    memberCount: number;
    activeMemberCount: number;
    totals: TeamUserUsageRow['totals'];
    engines: Record<string, { tokens: number; requests: number }>;
    /** Usage by channel, guest speakers included. */
    channels: Record<UsageChannel, { tokens: number; requests: number }>;
    models: Array<{ model: string; engine: string; tokens: number; requests: number }>;
    aiTrafficBytes: number;
    /** 0..100, 1 decimal place */
    sharePct: number;
    subDepartments: Array<{
        deptId: string;
        name: string;
        deptPath: string;
        memberCount: number;
        activeMemberCount: number;
        totals: TeamUserUsageRow['totals'];
        aiTrafficBytes: number;
        sharePct: number;
        accountIds: string[];
    }>;
    accountIds: string[];
    /**
     * Part of `totals` that came from group-chat speakers without a team account (already included
     * in `totals`, in no member row). Absent when there is none.
     */
    guestTotals?: TeamUserUsageRow['totals'];
}

/** Usage of unified group turns whose speaker has no team account, already grouped by department. */
export interface TeamGuestUsage {
    department: UsageAttribution['department'];
    totals: TeamUserUsageRow['totals'];
    engines: Record<string, { tokens: number; requests: number }>;
    /** Group robot usage by default when absent. */
    channels?: Partial<Record<UsageChannel, { tokens: number; requests: number }>>;
    models: ReadonlyArray<{ model: string; engine: string; tokens: number; requests: number }>;
    aiTrafficBytes: number;
}

const emptyUsageTotals = (): TeamUserUsageRow['totals'] => ({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, requests: 0, sessions: 0 });

function addUsageTotals(into: TeamUserUsageRow['totals'], from: TeamUserUsageRow['totals']): void {
    into.input += from.input;
    into.output += from.output;
    into.cacheRead += from.cacheRead;
    into.cacheWrite += from.cacheWrite;
    into.totalTokens += from.totalTokens;
    into.requests += from.requests;
    into.sessions += from.sessions;
}

/**
 * Splits `totalTenths` tenths of a percent across `weights` by largest remainder, so the parts
 * always add up to exactly `totalTenths` (no drift from rounding each share on its own).
 */
export function allocateShareTenths(weights: readonly number[], totalTenths: number): number[] {
    const sum = weights.reduce((acc, w) => acc + (w > 0 ? w : 0), 0);
    if (sum <= 0 || totalTenths <= 0) return weights.map(() => 0);
    const exact = weights.map((w) => ((w > 0 ? w : 0) / sum) * totalTenths);
    const floors = exact.map((value) => Math.floor(value));
    let remaining = totalTenths - floors.reduce((acc, value) => acc + value, 0);
    const order = exact
        .map((value, index) => ({ index, fraction: value - floors[index] }))
        .sort((a, b) => b.fraction - a.fraction || a.index - b.index);
    for (const item of order) {
        if (remaining <= 0) break;
        floors[item.index] += 1;
        remaining -= 1;
    }
    return floors;
}

/**
 * Rolls team usage up by top-level DingTalk department, with one sub-row per leaf department.
 *
 * Every account lands in exactly one top-level row and exactly one of its sub-rows (accounts
 * without a department go to the `__unassigned__` row), so nothing is counted twice and the
 * department totals add up to the team totals. `sharePct` is each row's part of the team's
 * tokens; the top-level shares add up to exactly 100.0 whenever the team used any tokens, and
 * the sub-row shares add up to their department's share.
 */
export function buildTeamDepartmentUsage(
    users: readonly TeamUserUsageRow[],
    /** Untruncated per-account model usage; `user.models` (top 12) is used when absent. */
    fullModelsByAccount?: ReadonlyMap<string, ReadonlyArray<{ model: string; engine: string; tokens: number; requests: number }>>,
    /** Usage of group speakers who have no team account: counted in their department, in no member row. */
    guests: readonly TeamGuestUsage[] = [],
): TeamDepartmentUsageRow[] {
    type Sub = TeamDepartmentUsageRow['subDepartments'][number];
    type Bucket = Omit<TeamDepartmentUsageRow, 'models' | 'sharePct' | 'subDepartments'> & {
        modelMap: Map<string, { model: string; engine: string; tokens: number; requests: number }>;
        subs: Map<string, Sub>;
    };
    const buckets = new Map<string, Bucket>();
    for (const user of users) {
        const department = user.department ?? null;
        const deptId = department ? department.topDeptId : UNASSIGNED_DEPARTMENT_ID;
        let bucket = buckets.get(deptId);
        if (!bucket) {
            bucket = {
                deptId,
                name: department ? department.topDeptName : UNASSIGNED_DEPARTMENT_NAME,
                ...(department ? {} : { isUnassigned: true }),
                memberCount: 0,
                activeMemberCount: 0,
                totals: emptyUsageTotals(),
                engines: {},
                channels: emptyChannelUsage(),
                aiTrafficBytes: 0,
                accountIds: [],
                modelMap: new Map(),
                subs: new Map(),
            };
            buckets.set(deptId, bucket);
        }
        const isActive = user.totals.requests > 0 || user.totals.totalTokens > 0;
        const aiBytes = user.traffic.effectiveAiBytes;
        if (user.identityKind !== 'specialist') {
            bucket.memberCount += 1;
            if (isActive) bucket.activeMemberCount += 1;
            bucket.accountIds.push(user.accountId);
        }
        addUsageTotals(bucket.totals, user.totals);
        bucket.aiTrafficBytes += aiBytes;
        addChannelUsage(bucket.channels, user.channels);
        for (const [engine, value] of Object.entries(user.engines)) {
            const entry = bucket.engines[engine] ?? (bucket.engines[engine] = { tokens: 0, requests: 0 });
            entry.tokens += value.tokens;
            entry.requests += value.requests;
        }
        for (const model of fullModelsByAccount?.get(user.accountId) ?? user.models) {
            const key = `${model.engine}:${model.model}`;
            const entry = bucket.modelMap.get(key) ?? { model: model.model, engine: model.engine, tokens: 0, requests: 0 };
            entry.tokens += model.tokens;
            entry.requests += model.requests;
            bucket.modelMap.set(key, entry);
        }
        if (department) {
            let sub = bucket.subs.get(department.leafDeptId);
            if (!sub) {
                sub = {
                    deptId: department.leafDeptId,
                    name: department.leafDeptName,
                    deptPath: department.deptPath,
                    memberCount: 0,
                    activeMemberCount: 0,
                    totals: emptyUsageTotals(),
                    aiTrafficBytes: 0,
                    sharePct: 0,
                    accountIds: [],
                };
                bucket.subs.set(department.leafDeptId, sub);
            }
            if (user.identityKind !== 'specialist') {
                sub.memberCount += 1;
                if (isActive) sub.activeMemberCount += 1;
                sub.accountIds.push(user.accountId);
            }
            addUsageTotals(sub.totals, user.totals);
            sub.aiTrafficBytes += aiBytes;
        }
    }

    for (const guest of guests) {
        const department = guest.department;
        const deptId = department ? department.topDeptId : UNASSIGNED_DEPARTMENT_ID;
        let bucket = buckets.get(deptId);
        if (!bucket) {
            bucket = {
                deptId,
                name: department ? department.topDeptName : UNASSIGNED_DEPARTMENT_NAME,
                ...(department ? {} : { isUnassigned: true }),
                memberCount: 0,
                activeMemberCount: 0,
                totals: emptyUsageTotals(),
                engines: {},
                channels: emptyChannelUsage(),
                aiTrafficBytes: 0,
                accountIds: [],
                modelMap: new Map(),
                subs: new Map(),
            };
            buckets.set(deptId, bucket);
        }
        addUsageTotals(bucket.totals, guest.totals);
        bucket.aiTrafficBytes += guest.aiTrafficBytes;
        bucket.guestTotals = bucket.guestTotals ?? emptyUsageTotals();
        addUsageTotals(bucket.guestTotals, guest.totals);
        addChannelUsage(bucket.channels, guest.channels
            ?? { dingtalk_group: { tokens: guest.totals.totalTokens, requests: guest.totals.requests } });
        for (const [engine, value] of Object.entries(guest.engines)) {
            const entry = bucket.engines[engine] ?? (bucket.engines[engine] = { tokens: 0, requests: 0 });
            entry.tokens += value.tokens;
            entry.requests += value.requests;
        }
        for (const model of guest.models) {
            const key = `${model.engine}:${model.model}`;
            const entry = bucket.modelMap.get(key) ?? { model: model.model, engine: model.engine, tokens: 0, requests: 0 };
            entry.tokens += model.tokens;
            entry.requests += model.requests;
            bucket.modelMap.set(key, entry);
        }
        if (department) {
            let sub = bucket.subs.get(department.leafDeptId);
            if (!sub) {
                sub = {
                    deptId: department.leafDeptId,
                    name: department.leafDeptName,
                    deptPath: department.deptPath,
                    memberCount: 0,
                    activeMemberCount: 0,
                    totals: emptyUsageTotals(),
                    aiTrafficBytes: 0,
                    sharePct: 0,
                    accountIds: [],
                };
                bucket.subs.set(department.leafDeptId, sub);
            }
            addUsageTotals(sub.totals, guest.totals);
            sub.aiTrafficBytes += guest.aiTrafficBytes;
        }
    }

    const ordered = [...buckets.values()].sort((a, b) =>
        Number(Boolean(a.isUnassigned)) - Number(Boolean(b.isUnassigned))
        || b.totals.totalTokens - a.totals.totalTokens
        || b.totals.requests - a.totals.requests
        || a.name.localeCompare(b.name));
    const topTenths = allocateShareTenths(ordered.map((bucket) => bucket.totals.totalTokens), 1000);
    return ordered.map((bucket, index) => {
        const { modelMap, subs, ...row } = bucket;
        const subRows = [...subs.values()].sort((a, b) => b.totals.totalTokens - a.totals.totalTokens || a.deptPath.localeCompare(b.deptPath));
        const subTenths = allocateShareTenths(subRows.map((sub) => sub.totals.totalTokens), topTenths[index]);
        return {
            ...row,
            models: [...modelMap.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 12),
            sharePct: topTenths[index] / 10,
            subDepartments: subRows.map((sub, subIndex) => ({ ...sub, sharePct: subTenths[subIndex] / 10 })),
        };
    });
}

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

export interface TeamComputePoolSlotUsageRow {
    machineId: string;
    machineName: string;
    slotLabel?: string;
    egressLabel?: string;
    totals: TeamUserUsageRow['totals'];
    engines: Record<string, { tokens: number; requests: number }>;
}

export interface TeamComputePoolUsageRow {
    poolId: string;
    poolName: string;
    isDefault: boolean;
    allowFallbackToDefault: boolean;
    departmentIds: string[];
    machineCount: number;
    /** Primary members attributed to this pool (each member counted once, zero double-counting). */
    memberCount: number;
    activeMemberCount: number;
    /** Additional members whose primary pool is elsewhere but who hold cross-pool authorization here. */
    extraMemberCount?: number;
    extraAccountIds?: string[];
    totals: TeamUserUsageRow['totals'];
    engines: Record<string, { tokens: number; requests: number }>;
    channels: Record<UsageChannel, { tokens: number; requests: number }>;
    models: Array<{ model: string; engine: string; tokens: number; requests: number }>;
    aiTrafficBytes: number;
    /** 0..100, 1 decimal place */
    sharePct: number;
    accountIds: string[];
    /** Cross-pool consumption on this pool's subscription slots initiated by external-pool members. */
    borrowed?: {
        totals: TeamUserUsageRow['totals'];
        sharePct: number;
        byDepartment: TeamComputePoolBorrowedDepartmentRow[];
    };
    /** Actual per-host / subscription-slot consumption rollup inside this pool. */
    slots?: TeamComputePoolSlotUsageRow[];
}

export interface PoolSlotExecutionBucket {
    totals: TeamUserUsageRow['totals'];
    sessionIds: Set<string>;
    engines: Record<string, { tokens: number; requests: number }>;
    channels: Record<UsageChannel, { tokens: number; requests: number }>;
    models: Map<string, { model: string; engine: string; tokens: number; requests: number }>;
    accountTokens: Map<string, number>;
    borrowedTotals: TeamUserUsageRow['totals'];
    borrowedSessionIds: Set<string>;
    borrowedByDept: Map<string, {
        deptId: string;
        deptName: string;
        topDeptId: string;
        topDeptName: string;
        tokens: number;
        requests: number;
        sessionIds: Set<string>;
        accountIds: Set<string>;
    }>;
    slots: Map<string, {
        machineId: string;
        machineName: string;
        slotLabel?: string;
        egressLabel?: string;
        totals: TeamUserUsageRow['totals'];
        sessionIds: Set<string>;
        engines: Record<string, { tokens: number; requests: number }>;
    }>;
}

/**
 * Rolls team usage up by compute pool (`default` + custom department pools), preserving every
 * configured pool even when its period usage is 0 so administrators can spot idle capacity.
 * - Headcount (`memberCount`, `accountIds`) counts every member ONCE in their primary pool.
 * - `extraMemberCount` / `extraAccountIds` separately tracks cross-pool authorized members.
 * - When `executionByPool` is supplied, tokens/requests/engines/channels/models/slots/borrowed
 *   reflect exact execution on each pool's subscription slots rather than home-pool approximation.
 */
export function buildTeamComputePoolUsage(
    users: readonly TeamUserUsageRow[],
    fullModelsByAccount?: ReadonlyMap<string, ReadonlyArray<{ model: string; engine: string; tokens: number; requests: number }>>,
    configuredPools: readonly ClusterPoolView[] = safeListClusterPools(),
    machinePools: Readonly<Record<string, string>> = safeListMachinePoolIds(),
    executionByPool?: ReadonlyMap<string, PoolSlotExecutionBucket>,
): TeamComputePoolUsageRow[] {
    type Bucket = Omit<TeamComputePoolUsageRow, 'models' | 'sharePct'> & {
        modelMap: Map<string, { model: string; engine: string; tokens: number; requests: number }>;
        extraAccountSet: Set<string>;
    };
    const machineCountByPool = new Map<string, number>();
    for (const pid of Object.values(machinePools)) {
        machineCountByPool.set(pid, (machineCountByPool.get(pid) ?? 0) + 1);
    }

    const emptyChannels = (): Record<UsageChannel, { tokens: number; requests: number }> => ({
        yulor_web: { tokens: 0, requests: 0 },
        dingtalk_dm: { tokens: 0, requests: 0 },
        dingtalk_group: { tokens: 0, requests: 0 },
    });

    const buckets = new Map<string, Bucket>();
    for (const pool of configuredPools) {
        buckets.set(pool.id, {
            poolId: pool.id,
            poolName: pool.name,
            isDefault: pool.isDefault,
            allowFallbackToDefault: pool.allowFallbackToDefault,
            departmentIds: [...pool.departmentIds],
            machineCount: machineCountByPool.get(pool.id) ?? 0,
            memberCount: 0,
            activeMemberCount: 0,
            extraMemberCount: 0,
            extraAccountIds: [],
            totals: emptyUsageTotals(),
            engines: {},
            channels: emptyChannels(),
            aiTrafficBytes: 0,
            accountIds: [],
            modelMap: new Map(),
            extraAccountSet: new Set(),
        });
    }

    const ensureBucket = (poolId: string, poolName?: string, isDefault?: boolean): Bucket => {
        let bucket = buckets.get(poolId);
        if (!bucket) {
            bucket = {
                poolId,
                poolName: poolName ?? (poolId === FALLBACK_DEFAULT_POOL_ID ? FALLBACK_DEFAULT_POOL_NAME : poolId),
                isDefault: isDefault ?? (poolId === FALLBACK_DEFAULT_POOL_ID),
                allowFallbackToDefault: false,
                departmentIds: [],
                machineCount: machineCountByPool.get(poolId) ?? 0,
                memberCount: 0,
                activeMemberCount: 0,
                extraMemberCount: 0,
                extraAccountIds: [],
                totals: emptyUsageTotals(),
                engines: {},
                channels: emptyChannels(),
                aiTrafficBytes: 0,
                accountIds: [],
                modelMap: new Map(),
                extraAccountSet: new Set(),
            };
            buckets.set(poolId, bucket);
        }
        return bucket;
    };

    // Always attribute member headcount strictly to their primary pool (zero double-counting),
    // and track cross-pool extra authorizations separately.
    for (const user of users) {
        const pid = user.computePool?.id ?? FALLBACK_DEFAULT_POOL_ID;
        const bucket = ensureBucket(pid, user.computePool?.name, user.computePool?.isDefault);
        if (user.identityKind !== 'specialist') {
            bucket.memberCount += 1;
            if (user.totals.totalTokens > 0 || user.totals.requests > 0) bucket.activeMemberCount += 1;
            bucket.accountIds.push(user.accountId);
        }

        if (user.identityKind !== 'specialist' && user.role !== 'admin' && Array.isArray(user.computePool?.extraPoolIds)) {
            for (const extraPid of user.computePool.extraPoolIds) {
                if (!extraPid || extraPid === pid) continue;
                const extraBucket = buckets.get(extraPid);
                if (!extraBucket || extraBucket.extraAccountSet.has(user.accountId)) continue;
                extraBucket.extraAccountSet.add(user.accountId);
                extraBucket.extraAccountIds!.push(user.accountId);
                extraBucket.extraMemberCount = extraBucket.extraAccountSet.size;
            }
        }

        if (!executionByPool) {
            addUsageTotals(bucket.totals, user.totals);
            bucket.aiTrafficBytes += user.traffic.effectiveAiBytes ?? user.traffic.totalBytes ?? 0;

            for (const [engine, stat] of Object.entries(user.engines)) {
                const cur = bucket.engines[engine] ?? { tokens: 0, requests: 0 };
                cur.tokens += stat.tokens;
                cur.requests += stat.requests;
                bucket.engines[engine] = cur;
            }
            for (const channel of USAGE_CHANNELS) {
                const stat = user.channels?.[channel];
                if (!stat) continue;
                bucket.channels[channel].tokens += stat.tokens;
                bucket.channels[channel].requests += stat.requests;
            }
            const models = fullModelsByAccount?.get(user.accountId) ?? user.models;
            for (const m of models) {
                const key = `${m.engine}:${m.model}`;
                const cur = bucket.modelMap.get(key) ?? { model: m.model, engine: m.engine, tokens: 0, requests: 0 };
                cur.tokens += m.tokens;
                cur.requests += m.requests;
                bucket.modelMap.set(key, cur);
            }
        }
    }

    if (executionByPool) {
        // Build per-account token distribution across actual pools so AI traffic splits accurately.
        const accountTotalExecTokens = new Map<string, number>();
        const accountExecByPool = new Map<string, Array<{ poolId: string; tokens: number }>>();
        for (const [poolId, exec] of executionByPool.entries()) {
            const bucket = ensureBucket(poolId);
            bucket.totals = {
                ...exec.totals,
                sessions: exec.sessionIds.size,
            };
            for (const [engine, stat] of Object.entries(exec.engines)) {
                bucket.engines[engine] = { tokens: stat.tokens, requests: stat.requests };
            }
            for (const channel of USAGE_CHANNELS) {
                const stat = exec.channels[channel];
                if (!stat) continue;
                bucket.channels[channel] = { tokens: stat.tokens, requests: stat.requests };
            }
            for (const [key, m] of exec.models.entries()) {
                bucket.modelMap.set(key, { ...m });
            }
            for (const [accountId, tokens] of exec.accountTokens.entries()) {
                if (tokens <= 0) continue;
                accountTotalExecTokens.set(accountId, (accountTotalExecTokens.get(accountId) ?? 0) + tokens);
                const list = accountExecByPool.get(accountId) ?? [];
                list.push({ poolId, tokens });
                accountExecByPool.set(accountId, list);
            }
            const borrowedTotalTokens = exec.borrowedTotals.totalTokens;
            if (borrowedTotalTokens > 0 || exec.borrowedTotals.requests > 0) {
                const byDepartment: TeamComputePoolBorrowedDepartmentRow[] = [...exec.borrowedByDept.values()]
                    .map((d) => ({
                        deptId: d.deptId,
                        deptName: d.deptName,
                        topDeptId: d.topDeptId,
                        topDeptName: d.topDeptName,
                        tokens: d.tokens,
                        requests: d.requests,
                        sessions: d.sessionIds.size,
                        accountCount: d.accountIds.size,
                    }))
                    .sort((a, b) => b.tokens - a.tokens || b.requests - a.requests || a.deptName.localeCompare(b.deptName));
                bucket.borrowed = {
                    totals: { ...exec.borrowedTotals, sessions: exec.borrowedSessionIds.size },
                    sharePct: bucket.totals.totalTokens > 0
                        ? Math.round((borrowedTotalTokens / bucket.totals.totalTokens) * 1000) / 10
                        : 0,
                    byDepartment,
                };
            }
            if (exec.slots.size > 0) {
                bucket.slots = [...exec.slots.values()]
                    .map((slot) => ({
                        machineId: slot.machineId,
                        machineName: slot.machineName,
                        ...(slot.slotLabel ? { slotLabel: slot.slotLabel } : {}),
                        ...(slot.egressLabel ? { egressLabel: slot.egressLabel } : {}),
                        totals: { ...slot.totals, sessions: slot.sessionIds.size },
                        engines: slot.engines,
                    }))
                    .sort((a, b) => b.totals.totalTokens - a.totals.totalTokens || b.totals.requests - a.totals.requests || a.machineName.localeCompare(b.machineName));
            }
        }
        for (const user of users) {
            const bytes = user.traffic.effectiveAiBytes ?? user.traffic.totalBytes ?? 0;
            if (bytes <= 0) continue;
            const totalTok = accountTotalExecTokens.get(user.accountId) ?? 0;
            const dist = accountExecByPool.get(user.accountId);
            if (!dist || dist.length === 0 || totalTok <= 0) {
                const fallbackPid = user.computePool?.id ?? FALLBACK_DEFAULT_POOL_ID;
                ensureBucket(fallbackPid, user.computePool?.name, user.computePool?.isDefault).aiTrafficBytes += bytes;
                continue;
            }
            const parts = allocateShareTenths(dist.map((d) => d.tokens), Math.round(bytes));
            for (let i = 0; i < dist.length; i += 1) {
                ensureBucket(dist[i].poolId).aiTrafficBytes += parts[i] ?? 0;
            }
        }
    }

    const ordered = [...buckets.values()].sort((a, b) =>
        b.totals.totalTokens - a.totals.totalTokens
        || b.totals.requests - a.totals.requests
        || Number(a.isDefault) - Number(b.isDefault)
        || a.poolName.localeCompare(b.poolName));
    const shares = allocateShareTenths(ordered.map((b) => b.totals.totalTokens), 1000);
    return ordered.map((bucket, idx) => {
        const { modelMap, extraAccountSet: _extraSet, ...row } = bucket;
        return {
            ...row,
            models: [...modelMap.values()].sort((a, b) => b.tokens - a.tokens).slice(0, 12),
            sharePct: shares[idx] / 10,
        };
    });
}

const TEAM_USAGE_PAGE_SIZE = 5000;
const TEAM_USAGE_MAX_ROWS = 1_000_000;

/**
 * Empirically calibrated fallback estimate of outbound AI provider bytes, applied
 * ONLY to historical hours that have no real proxy/nettop measurement yet.
 * - Claude & Antigravity re-transmit full conversation context on each turn (~3.8 B/tok after wire compression).
 * - Codex Responses API reuses server-side state more frequently (~0.5x cacheRead factor).
 */
export function estimateUsageRecordAiBytes(rec: UsageRecord): { up: number; down: number } {
    const t = rec.tokens;
    const upTokens = rec.engine === 'codex'
        ? (t.input + t.cacheWrite + t.cacheRead * 0.5)
        : (t.input + t.cacheWrite + t.cacheRead);
    const up = Math.round(upTokens * 3.8 + 2048);
    const down = Math.round(t.output * 6 + 1024);
    return { up, down };
}

const USAGE_PAGE_SIZE = 5000;
const COLLECTED_SINCE_TTL_MS = 10 * 60_000;
const collectedSinceCache = new Map<string, { value: number | null; fetchedAt: number }>();

export interface MachineDispatchSessionItem {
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

export interface MachineDispatchHeatmapCell {
    slot: number;
    label: string;
    sessions: number;
    requests: number;
    tokens: number;
}

export interface MachineDispatchRow {
    machineId: string;
    machineName: string;
    online: boolean;
    platform?: string | null;
    deviceRole: MachineDeviceRole;
    clusterMode?: MachineClusterMode;
    poolId?: string;
    poolName?: string;
    concurrency: {
        activeTotal: number;
        activeOwner: number;
        activeShared: number;
        running: number;
        maxMachineTotal: number;
        maxSharedAccount: number;
        maxOwner: number;
    };
    sessions: MachineDispatchSessionItem[];
    heatmap: MachineDispatchHeatmapCell[];
    totals: {
        sessions: number;
        requests: number;
        tokens: number;
    };
}

export interface MachineDispatchResponse {
    range: { start: number; end: number };
    granularity: 'hour' | 'day';
    slotLabels: string[];
    machines: MachineDispatchRow[];
    pools?: Array<{ id: string; name: string; isDefault: boolean }>;
    generatedAt: number;
    truncated?: boolean;
}

function formatAccountDisplayName(firstName?: string | null, lastName?: string | null): string | undefined {
    const parts = [firstName?.trim(), lastName?.trim()].filter((v): v is string => Boolean(v));
    return parts.length > 0 ? parts.join(' ') : undefined;
}

function safeConcurrencyLimit(value: unknown): number {
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 200 ? value : 0;
}

function buildDispatchSlots(
    start: number,
    end: number,
    tzOffsetMinutes: number,
): { granularity: 'hour' | 'day'; slotLabels: string[]; slotIndexFor: (ts: number) => number } {
    const spanMs = end - start;
    const shiftMs = tzOffsetMinutes * 60_000;
    if (spanMs <= 48 * 3600_000) {
        const slotLabels = Array.from({ length: 24 }, (_, h) => String(h).padStart(2, '0'));
        return {
            granularity: 'hour',
            slotLabels,
            slotIndexFor: (ts: number) => (((Math.floor((ts - shiftMs) / 3600_000) % 24) + 24) % 24),
        };
    }
    const startDay = Math.floor((start - shiftMs) / 86400_000);
    const endDay = Math.floor(((end - 1) - shiftMs) / 86400_000);
    // An unaligned 32-day window can cross 33 local calendar dates; keep the full window.
    const count = Math.min(33, Math.max(1, endDay - startDay + 1));
    const slotLabels = Array.from({ length: count }, (_, idx) => {
        const d = new Date((startDay + idx) * 86400_000);
        const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
        const dd = String(d.getUTCDate()).padStart(2, '0');
        return `${mm}/${dd}`;
    });
    return {
        granularity: 'day',
        slotLabels,
        slotIndexFor: (ts: number) => {
            const idx = Math.floor((ts - shiftMs) / 86400_000) - startDay;
            return idx >= 0 && idx < count ? idx : -1;
        },
    };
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
    /** Sanitized merged team weekly quota across engines this member may interactively use. */
    weeklyQuota?: MemberWeeklyQuotaSummary;
    generatedAt: number;
    truncated?: boolean;
}

const ME_RESOURCE_CARD_WINDOW_HOURS = 72;
const ME_RESOURCE_CARD_CACHE_TTL_MS = 15_000;
const ME_RESOURCE_CARD_MAX_ROWS = 200_000;
const meResourceCardCache = new Map<string, { value: MemberResourceCardResponse; fetchedAt: number; weeklyQuotaEnabled: boolean }>();

export function resetUsageAnalyticsCachesForTests(): void {
    collectedSinceCache.clear();
    meResourceCardCache.clear();
}

/** Fast structural check for already-validated u2 UsageRecord payloads stored in JSON. */
function fastReadUsageRecord(raw: unknown): UsageRecord | null {
    if (!raw || typeof raw !== 'object') return null;
    const r = raw as Record<string, unknown>;
    const engine = r.engine;
    if (engine !== 'claude' && engine !== 'codex' && engine !== 'agy') return null;
    if (typeof r.key !== 'string' || typeof r.sessionId !== 'string' || typeof r.machineId !== 'string') return null;
    if (typeof r.occurredAt !== 'number' || !Number.isFinite(r.occurredAt)) return null;
    const t = r.tokens as Record<string, unknown> | null | undefined;
    if (!t || typeof t !== 'object') return null;
    const input = t.input, output = t.output, cacheRead = t.cacheRead, cacheWrite = t.cacheWrite;
    if (
        typeof input !== 'number' || !Number.isFinite(input) || input < 0
        || typeof output !== 'number' || !Number.isFinite(output) || output < 0
        || typeof cacheRead !== 'number' || !Number.isFinite(cacheRead) || cacheRead < 0
        || typeof cacheWrite !== 'number' || !Number.isFinite(cacheWrite) || cacheWrite < 0
    ) {
        return null;
    }
    if (typeof r.projectKey === 'string' && !/^[a-f0-9]{16,64}$/.test(r.projectKey)) return null;
    if (r.isWorker !== undefined && typeof r.isWorker !== 'boolean') return null;
    return raw as UsageRecord;
}

function parseCompositeCursor(cursor: string | undefined): { kind: 'none' } | { kind: 'composite'; createdAt: Date; id: string } | { kind: 'legacy'; id: string } {
    if (!cursor) return { kind: 'none' };
    const sep = cursor.indexOf('|');
    if (sep > 0) {
        const ms = Number(cursor.slice(0, sep));
        const id = cursor.slice(sep + 1);
        if (Number.isFinite(ms) && ms > 0 && id.length > 0) {
            return { kind: 'composite', createdAt: new Date(ms), id };
        }
    }
    return { kind: 'legacy', id: cursor };
}

type ExternalQueryBreakdownItem = {
    engine: UsageRecord['engine'];
    model: string | null;
    requests: number;
    tokens: number;
    input: number;
    output: number;
    cacheRead: number;
    cacheWrite: number;
};

function normalizeExternalEngine(raw: string | undefined): UsageRecord['engine'] {
    if (raw === 'claude' || raw === 'codex' || raw === 'agy') return raw;
    return 'agy';
}

/**
 * Resolves a federated usage bucket into consistent breakdown items shared by both
 * `/v2/usage/query` and `/v2/usage/team-breakdown`, ensuring legacy buckets without
 * an explicit breakdown still reconcile identically across views.
 */
function resolveExternalBucketItems(b: ExternalAnalyticsBucket): ExternalQueryBreakdownItem[] {
    if (b.breakdown.length > 0) {
        return b.breakdown.map((item) => ({
            engine: normalizeExternalEngine(item.engine),
            model: item.model && item.model !== 'unknown' ? item.model : null,
            requests: Math.max(1, item.requests),
            tokens: item.tokens,
            input: item.input,
            output: item.output,
            cacheRead: item.cacheRead,
            cacheWrite: item.cacheWrite,
        }));
    }
    const bTot = b.hasTokenSplit ? (b.input + b.output + b.cacheRead + b.cacheWrite) : b.tokens;
    if (bTot <= 0 && b.requests <= 0) return [];
    return [{
        engine: 'agy',
        model: null,
        requests: Math.max(1, b.requests),
        tokens: bTot,
        input: b.input,
        output: b.output,
        cacheRead: b.cacheRead,
        cacheWrite: b.cacheWrite,
    }];
}

function parseExternalPageCursor(cursor: string | undefined): { version: number; offset: number } | 'invalid' | null {
    if (!cursor || !cursor.startsWith('b:')) return null;
    const match = /^b:(\d{1,15}):(\d{1,9})$/.exec(cursor);
    if (!match) return 'invalid';
    const version = Number.parseInt(match[1], 10);
    const offset = Number.parseInt(match[2], 10);
    if (!Number.isSafeInteger(version) || version < 0 || !Number.isSafeInteger(offset) || offset < 0) return 'invalid';
    return { version, offset };
}

// Independent deterministic budgets prevent service accounts from displacing human seats.
async function usageRoster() {
    const options = {
        select: {
            id: true, username: true, firstName: true, lastName: true, role: true, enabled: true,
            dingtalkBinding: { select: { userId: true } },
        },
        orderBy: [{ createdAt: 'asc' as const }, { id: 'asc' as const }],
        take: 500,
    };
    const [humans, services] = await Promise.all([
        db.account.findMany({ ...options, where: withHumanAccountWhere() }),
        db.account.findMany({ ...options, where: { username: { startsWith: SPECIALIST_SERVICE_USERNAME_PREFIX } } }),
    ]);
    return [...humans, ...services];
}

// Cost is the reported amount only. Token-only federation buckets never imply an invented price.
async function visibleUsageAccounts<T extends IdentityAccount>(roster: T[], viewerId: string, role: 'admin' | 'executive' | 'co_admin') {
    if (role === 'admin') return roster;
    const lookup = indexIdentities(roster);
    const audience = roster.some(a => identityKind(a) === 'specialist')
        ? await loadAccountAudienceContext(viewerId).catch(() => null) : null;
    return roster.filter(a => identityKind(a) === 'specialist'
        ? mayInspectIdentity(lookup(a), viewerId, role, audience)
        : role !== 'executive' || a.role !== 'admin');
}

export async function loadIdentityUsage(accounts: IdentityAccount[], start: number, end: number, filter: IdentityFilter = 'all') {
    const usage = identityUsage(accounts, filter);
    const ids = accounts.map(a => a.id);
    if (!ids.length) return usage.summary();
    let cursor: string | undefined;
    for (let scanned = 0; scanned < TEAM_USAGE_MAX_ROWS; scanned += TEAM_USAGE_PAGE_SIZE) {
        const page = await db.usageReport.findMany({
            where: { accountId: { in: ids }, key: { startsWith: 'u2:' }, sessionId: { not: null },
                createdAt: { gte: new Date(start), lt: new Date(end) }, ...(cursor ? { id: { gt: cursor } } : {}) },
            select: { id: true, accountId: true, data: true }, orderBy: { id: 'asc' }, take: TEAM_USAGE_PAGE_SIZE,
        });
        for (const row of page) {
            const rec = fastReadUsageRecord(row.data.detail);
            if (!rec) continue;
            const attribution = sanitizeUsageAttribution(row.data.attribution);
            const id = attribution ? attribution.speakerAccountId : row.accountId;
            if (id) usage.record(id, usageTotal(rec.tokens), 1, row.data.cost?.total);
        }
        if (page.length < TEAM_USAGE_PAGE_SIZE) break;
        cursor = page[page.length - 1].id;
    }
    for (const b of externalUsageStore.listAnalyticsBuckets({ sinceMs: start, untilMs: end })) {
        usage.record(b.accountId, b.hasTokenSplit ? b.input + b.output + b.cacheRead + b.cacheWrite : b.tokens, b.requests);
    }
    return usage.summary();
}

export function usageAnalyticsRoutes(app: Fastify) {
    quotaHistoryRoutes(app);
    app.post('/v2/usage/query', { preHandler: app.authenticate, schema: { body: z.object({
        start: z.number().int().positive(), end: z.number().int().positive(),
        updatedSince: z.number().int().nonnegative().optional(),
        snapshotAt: z.number().int().positive().optional(), cursor: z.string().max(200).optional(),
        scope: z.enum(['mine', 'team']).optional(),
        poolId: z.string().regex(USAGE_POOL_ID_RE).optional(),
    }) } }, async (request, reply) => {
        const { start, end, updatedSince, cursor, poolId: filterPoolId } = request.body;
        const scope = request.body.scope ?? 'mine';
        let teamViewerRole: string | null = null;
        if (scope === 'team') {
            const actor = await db.account.findUnique({ where: { id: request.userId }, select: { role: true, enabled: true } });
            if (!actor?.enabled || (actor.role !== 'admin' && actor.role !== 'executive' && actor.role !== 'co_admin')) {
                return reply.code(403).send({ error: '需要管理员或协管员权限' });
            }
            teamViewerRole = actor.role;
        }
        if (end <= start || end - start > 32 * 86400_000) return reply.code(400).send({ error: 'Invalid time range' });
        const extCursor = parseExternalPageCursor(cursor);
        if (extCursor === 'invalid') return reply.code(400).send({ error: 'Invalid cursor' });
        const isExtPageCursor = extCursor !== null;
        const extStoreVersion = externalUsageStore.getVersion();
        if (isExtPageCursor && extCursor.version !== extStoreVersion) {
            return reply.code(409).send({ error: 'Usage snapshot updated; restart query from first page.', code: 'usage_snapshot_stale' });
        }
        const now = Date.now();
        const snapshotAt = Math.min(request.body.snapshotAt ?? now, now);
        const base = scope === 'team'
            ? { key: { startsWith: 'u2:' }, sessionId: { not: null } }
            : { accountId: request.userId, key: { startsWith: 'u2:' }, sessionId: { not: null } };
        const parsedCursor = isExtPageCursor ? { kind: 'none' as const } : parseCompositeCursor(cursor);

        const createdAtRange = { gte: new Date(start), lt: new Date(end) };
        const updatedAtRange = { ...(updatedSince ? { gte: new Date(updatedSince) } : {}), lte: new Date(snapshotAt) };

        const where = parsedCursor.kind === 'composite'
            ? {
                ...base,
                AND: [
                    { createdAt: createdAtRange },
                    { updatedAt: updatedAtRange },
                    {
                        OR: [
                            { createdAt: { gt: parsedCursor.createdAt } },
                            { createdAt: parsedCursor.createdAt, id: { gt: parsedCursor.id } },
                        ],
                    },
                ],
            }
            : {
                ...base,
                createdAt: createdAtRange,
                updatedAt: updatedAtRange,
                ...(parsedCursor.kind === 'legacy' ? { id: { gt: parsedCursor.id } } : {}),
            };

        const orderBy = parsedCursor.kind === 'legacy'
            ? { id: 'asc' as const }
            : [{ createdAt: 'asc' as const }, { id: 'asc' as const }];

        const collectedCacheKey = scope === 'team' ? '__team__' : request.userId;
        const cachedFirst = collectedSinceCache.get(collectedCacheKey);
        const needCollectedSince = !cursor && (!cachedFirst || now - cachedFirst.fetchedAt > COLLECTED_SINCE_TTL_MS);

        const [reports, first] = isExtPageCursor
            ? [[], null]
            : await Promise.all([
                db.usageReport.findMany({
                    where,
                    orderBy,
                    take: USAGE_PAGE_SIZE + 1,
                    select: { id: true, accountId: true, createdAt: true, data: true },
                }),
                needCollectedSince
                    ? db.usageReport.findFirst({ where: base, orderBy: { createdAt: 'asc' }, select: { createdAt: true } })
                    : Promise.resolve(null),
            ]);

        let collectedSince = cachedFirst?.value ?? null;
        if (needCollectedSince) {
            collectedSince = first?.createdAt.getTime() ?? null;
            collectedSinceCache.set(collectedCacheKey, { value: collectedSince, fetchedAt: now });
        }

        const hasMore = reports.length > USAGE_PAGE_SIZE;
        const pageRows = hasMore ? reports.slice(0, USAGE_PAGE_SIZE) : reports;
        // For non-admin team viewers (executive/co_admin), apply strict default-deny masking:
        // a non-self row reveals its real sessionId & account attribution ONLY when BOTH account role (non-admin)
        // AND session record (owned by row account, non-confidential tag, cleanly decrypted non-confidential metadata) are verified.
        let accountRoleById = new Map<string, string>();
        let verifiedVisibleSessionOwnerById = new Map<string, string>();
        if (scope === 'team' && teamViewerRole !== 'admin' && pageRows.length > 0) {
            const pageAccountIds = Array.from(new Set(pageRows.map((r) => r.accountId).filter((id): id is string => typeof id === 'string' && id.length > 0)));
            const pageSessionIds = Array.from(new Set(
                pageRows
                    .map((r) => fastReadUsageRecord((r.data as any)?.detail)?.sessionId)
                    .filter((sid): sid is string => typeof sid === 'string' && sid.length > 0),
            ));
            const [accountRows, sessionRows] = await Promise.all([
                pageAccountIds.length > 0
                    ? db.account.findMany({ where: { id: { in: pageAccountIds } }, select: { id: true, role: true } })
                    : Promise.resolve([]),
                pageSessionIds.length > 0
                    ? db.session.findMany({
                        where: { id: { in: pageSessionIds } },
                        select: { id: true, accountId: true, tag: true, metadata: true, dataEncryptionKey: true },
                    })
                    : Promise.resolve([]),
            ]);
            accountRoleById = new Map((accountRows ?? []).map((a) => [a.id, a.role]));
            for (const s of sessionRows ?? []) {
                if (s.accountId === request.userId) {
                    verifiedVisibleSessionOwnerById.set(s.id, s.accountId);
                    continue;
                }
                if (isConfidentialSessionTag(s.tag)) continue;
                if (!s.dataEncryptionKey || typeof s.metadata !== 'string' || !s.metadata.trim()) continue;
                try {
                    const decrypted = await lmcAuth.withResourceKey(
                        db,
                        { accountId: s.accountId, ownerKey: s.dataEncryptionKey, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, s.metadata),
                    );
                    if (
                        decrypted
                        && typeof decrypted === 'object'
                        && !Array.isArray(decrypted)
                        && !isConfidentialSession({ tag: s.tag, metadata: decrypted as Record<string, unknown> })
                    ) {
                        verifiedVisibleSessionOwnerById.set(s.id, s.accountId);
                    }
                } catch {
                    // Fail closed when a non-self session's metadata cannot be decrypted/verified.
                }
            }
        }
        const records: UsageRecord[] = [];
        const sessionAccounts: Record<string, string> = {};
        const configuredPools = scope === 'team' ? safeListClusterPools() : [];
        const poolNameById = new Map(configuredPools.map((p) => [p.id, p.name]));
        const machinePools: Record<string, { poolId: string; poolName: string }> = {};
        for (const r of pageRows) {
            const detail = fastReadUsageRecord((r.data as any)?.detail);
            if (!detail) continue;
            if (scope === 'team' && detail.machineId) {
                const mPoolId = safeGetMachinePoolId(detail.machineId);
                if (!machinePools[detail.machineId]) {
                    machinePools[detail.machineId] = {
                        poolId: mPoolId,
                        poolName: poolNameById.get(mPoolId) ?? FALLBACK_DEFAULT_POOL_NAME,
                    };
                }
                if (filterPoolId && mPoolId !== filterPoolId) continue;
            }
            const rowAccountRole = typeof r.accountId === 'string' && r.accountId.length > 0
                ? accountRoleById.get(r.accountId)
                : undefined;
            const isOwnRow = typeof r.accountId === 'string' && r.accountId === request.userId;
            const isVerifiedNonSelfRow = Boolean(
                typeof r.accountId === 'string'
                && rowAccountRole
                && rowAccountRole !== 'admin'
                && verifiedVisibleSessionOwnerById.get(detail.sessionId) === r.accountId,
            );
            const isProtectedRow = scope === 'team' && teamViewerRole !== 'admin' && !isOwnRow && !isVerifiedNonSelfRow;
            if (isProtectedRow) {
                records.push({
                    ...detail,
                    sessionId: 'protected',
                    channel: resolveStoredUsageChannel(r.data),
                });
                continue;
            }
            records.push({ ...detail, channel: resolveStoredUsageChannel(r.data) });
            if (scope === 'team' && typeof r.accountId === 'string' && r.accountId.length > 0) {
                sessionAccounts[detail.sessionId] = r.accountId;
            }
        }
        const lastRow = hasMore ? pageRows[pageRows.length - 1] : null;
        let nextCursor: string | null = lastRow
            ? (parsedCursor.kind === 'legacy' || !(lastRow.createdAt instanceof Date)
                ? lastRow.id
                : `${lastRow.createdAt.getTime()}|${lastRow.id}`)
            : null;

        // Seamlessly merge pure-numeric federated usage buckets with bounded pagination (<= USAGE_PAGE_SIZE per page)
        // under each member's own accountId (zero external-source labels, zero private session/machine metadata).
        if (!hasMore) {
            const effectiveExtUntil = Math.min(end, snapshotAt + 1);
            const extBuckets = effectiveExtUntil > start
                ? externalUsageStore.listAnalyticsBuckets({
                    sinceMs: start,
                    untilMs: effectiveExtUntil,
                    accountId: scope === 'mine' ? request.userId : undefined,
                    updatedSince,
                })
                : [];
            if (extBuckets.length > 0) {
                const extAccountIds = Array.from(new Set(extBuckets.map((b) => b.accountId)));
                const extAccounts = await db.account.findMany({
                    where: withHumanAccountWhere({ id: { in: extAccountIds } }),
                    select: { id: true, role: true },
                });
                const validExtAccountRole = new Map((extAccounts ?? []).map((a) => [a.id, a.role]));
                const extDepartments = scope === 'team' && filterPoolId && validExtAccountRole.size > 0
                    ? await resolveAccountDepartments(Array.from(validExtAccountRole.keys())).catch(() => new Map<string, AccountDepartmentInfo | null>())
                    : new Map<string, AccountDepartmentInfo | null>();
                const deptPoolIdx = scope === 'team' && filterPoolId ? safeDepartmentPoolIndex() : new Map<string, string>();

                const filteredBuckets: Array<{ bucket: ExternalAnalyticsBucket; items: ExternalQueryBreakdownItem[] }> = [];
                let totalExpandedRecords = 0;
                for (const b of extBuckets) {
                    const acctRole = validExtAccountRole.get(b.accountId);
                    if (!acctRole) continue;
                    if (scope === 'team' && filterPoolId) {
                        const dept = extDepartments.get(b.accountId) ?? null;
                        const primaryPool = resolvePoolAttributionFromDepartment(b.accountId, acctRole, dept, deptPoolIdx).poolId;
                        if (primaryPool !== filterPoolId) continue;
                    }
                    const items = resolveExternalBucketItems(b);
                    if (items.length === 0) continue;
                    filteredBuckets.push({ bucket: b, items });
                    for (const item of items) {
                        totalExpandedRecords += Math.min(200, Math.max(1, item.requests));
                    }
                    if (!cursor && (collectedSince === null || b.startMs < collectedSince)) {
                        collectedSince = b.startMs;
                    }
                }

                const expandPerRequest = totalExpandedRecords <= 50_000;
                const splitInt = (total: number, parts: number, index: number): number => {
                    const baseVal = Math.floor(total / parts);
                    return index === 0 ? total - baseVal * (parts - 1) : baseVal;
                };
                const startOffset = extCursor ? extCursor.offset : 0;
                const pageBudget = Math.max(0, USAGE_PAGE_SIZE - records.length);
                let globalIndex = 0;
                let emitted = 0;
                let moreExternal = false;

                if (pageBudget === 0 && filteredBuckets.length > 0) {
                    moreExternal = true;
                } else {
                    outer: for (const { bucket: b, items } of filteredBuckets) {
                        const isOwnExt = b.accountId === request.userId;
                        const isProtectedExt = scope === 'team' && teamViewerRole !== 'admin' && !isOwnExt;
                        const dayBucket = Math.floor(b.startMs / 86_400_000);
                        const sidBasis = b.sessionTags[0]
                            ? `${b.sourceId}:${b.accountId}:tag:${b.sessionTags[0]}`
                            : `${b.sourceId}:${b.accountId}:day:${dayBucket}`;
                        const neutralSid = isProtectedExt
                            ? 'protected'
                            : `s_${createHash('sha256').update(sidBasis).digest('hex').slice(0, 12)}`;

                        for (let itemIdx = 0; itemIdx < items.length; itemIdx += 1) {
                            const item = items[itemIdx];
                            const count = expandPerRequest ? Math.min(200, Math.max(1, item.requests)) : 1;
                            if (globalIndex + count <= startOffset) {
                                globalIndex += count;
                                continue;
                            }
                            const span = Math.max(0, Math.min(effectiveExtUntil - 1, b.endMs) - b.startMs);
                            const firstPart = Math.max(0, startOffset - globalIndex);
                            for (let part = firstPart; part < count; part += 1) {
                                if (emitted >= pageBudget) {
                                    moreExternal = true;
                                    break outer;
                                }
                                const ts = count > 1 && span > 0
                                    ? Math.min(effectiveExtUntil - 1, b.startMs + Math.floor((span * part) / (count - 1)))
                                    : Math.min(effectiveExtUntil - 1, b.startMs);
                                const hashKey = createHash('sha256')
                                    .update(`${b.sourceId}:${b.accountId}:${b.channel}:${b.startMs}:${item.engine}:${item.model ?? ''}:${itemIdx}:${part}`)
                                    .digest('hex')
                                    .slice(0, 24);
                                records.push({
                                    key: `u2:${item.engine}:${hashKey}`,
                                    sessionId: neutralSid,
                                    machineId: 'default',
                                    engine: item.engine,
                                    model: item.model,
                                    startedAt: ts,
                                    occurredAt: ts,
                                    tokens: {
                                        input: splitInt(item.input, count, part),
                                        output: splitInt(item.output, count, part),
                                        cacheRead: splitInt(item.cacheRead, count, part),
                                        cacheWrite: splitInt(item.cacheWrite, count, part),
                                    },
                                    channel: b.channel,
                                });
                                if (scope === 'team' && !isProtectedExt) {
                                    sessionAccounts[neutralSid] = b.accountId;
                                }
                                emitted += 1;
                            }
                            globalIndex += count;
                        }
                    }
                }
                if (moreExternal) {
                    nextCursor = `b:${extStoreVersion}:${startOffset + emitted}`;
                }
            }
        }
        if (scope === 'team') {
            return {
                records,
                nextCursor,
                snapshotAt,
                collectedSince,
                sessionAccounts,
                machinePools,
                pools: configuredPools.map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault })),
            };
        }
        return { records, nextCursor, snapshotAt, collectedSince };
    });

    // Authenticated machine daemon ingestion of real measured per-session AI outbound traffic.
    app.post('/v2/usage/ai-traffic', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                machineId: z.string().min(1).max(191),
                entries: z.array(z.object({
                    sessionId: z.string().min(1).max(191),
                    provider: z.enum(AI_TRAFFIC_PROVIDERS as [string, ...string[]] as ['claude', 'openai', 'antigravity']),
                    upBytes: z.number().nonnegative().max(100 * 1024 * 1024 * 1024),
                    downBytes: z.number().nonnegative().max(100 * 1024 * 1024 * 1024),
                    occurredAt: z.number().int().positive().optional(),
                })).min(1).max(200),
            }),
        },
    }, async (request, reply) => {
        const { machineId, entries } = request.body;
        const ownedMachine = await db.machine.findFirst({
            where: { id: machineId, accountId: request.userId },
            select: { id: true },
        });
        if (!ownedMachine) {
            return reply.code(403).send({ error: 'Machine not owned by authenticated account' });
        }

        const uniqueSessionIds = Array.from(new Set(entries.map((e) => e.sessionId)));
        const sessions = await db.session.findMany({
            where: { id: { in: uniqueSessionIds } },
            select: { id: true, accountId: true },
        });
        const sessionAccountMap = new Map<string, string>();
        for (const s of sessions) {
            sessionAccountMap.set(s.id, s.accountId);
        }

        // For sessions belonging to other accounts (shared-device members), fail closed unless
        // an authorized lmcDeviceRun or machine execute grant exists.
        const foreignSessionIds = sessions
            .filter((s) => s.accountId !== request.userId)
            .map((s) => s.id);
        const authorizedForeignSessions = new Set<string>();
        const authorizedForeignAccounts = new Set<string>();
        if (foreignSessionIds.length > 0) {
            const [runs, policy] = await Promise.all([
                db.lmcDeviceRun.findMany({
                    where: { machineId, sessionId: { in: foreignSessionIds } },
                    select: { sessionId: true, accountId: true },
                }),
                db.lmcResourcePolicy.findUnique({
                    where: { kind_resourceId: { kind: 'machine', resourceId: machineId } },
                    include: { grants: true },
                }),
            ]);
            for (const run of runs) {
                if (sessionAccountMap.get(run.sessionId) === run.accountId) {
                    authorizedForeignSessions.add(run.sessionId);
                }
            }
            for (const grant of policy?.grants ?? []) {
                const actions = Array.isArray(grant.actions)
                    ? (grant.actions as unknown[]).filter((a): a is string => typeof a === 'string')
                    : [];
                if (actions.some((a) => a === 'execute' || a.startsWith('execute:'))) {
                    authorizedForeignAccounts.add(grant.accountId);
                }
            }
        }

        const now = Date.now();
        const minOccurredAt = now - 7 * 86400_000;
        const maxOccurredAt = now + 300_000;
        let accepted = 0;

        for (const entry of entries) {
            const ownerAccountId = sessionAccountMap.get(entry.sessionId);
            if (!ownerAccountId) continue;
            if (
                ownerAccountId !== request.userId
                && !authorizedForeignSessions.has(entry.sessionId)
                && !authorizedForeignAccounts.has(ownerAccountId)
            ) {
                continue;
            }
            const rawTs = entry.occurredAt ?? now;
            const occurredAt = rawTs >= minOccurredAt && rawTs <= maxOccurredAt ? rawTs : now;
            if (entry.upBytes <= 0 && entry.downBytes <= 0) continue;
            recordAccountAiTraffic({
                accountId: ownerAccountId,
                provider: entry.provider,
                machineId,
                upBytes: entry.upBytes,
                downBytes: entry.downBytes,
                occurredAt,
            });
            accepted += 1;
        }

        return { ok: true, accepted };
    });

    // Admin-only per-user analytics breakdown across CLI, models, active hours,
    // request frequency, live/peak memory RSS, and real AI outbound / sync / attachment traffic.
    app.post('/v2/usage/team-breakdown', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                identityFilter: z.enum(['all', 'human', 'specialist']).optional(),
                start: z.number().int().positive(),
                end: z.number().int().positive(),
                tzOffsetMinutes: z.number().int().min(-840).max(840).optional(),
            }),
        },
    }, async (request, reply) => {
        const actor = await db.account.findUnique({ where: { id: request.userId }, select: { role: true, enabled: true } });
        if (!actor?.enabled || (actor.role !== 'admin' && actor.role !== 'executive' && actor.role !== 'co_admin')) {
            return reply.code(403).send({ error: '需要管理员、高管或协管员权限' });
        }
        const isExecutiveReadOnlyViewer = actor.role === 'executive';
        const { start, end } = request.body;
        const tzOffsetMinutes = request.body.tzOffsetMinutes ?? 0;
        if (end <= start || end - start > 32 * 86400_000) {
            return reply.code(400).send({ error: 'Invalid time range' });
        }

        const startDate = new Date(start);
        const endDate = new Date(end);
        const [roster, fileAssets, activeSessions] = await Promise.all([
            usageRoster(),
            db.fileAsset.findMany({
                where: { createdAt: { gte: startDate, lt: endDate }, state: 'ready' },
                select: { accountId: true, size: true },
                orderBy: { createdAt: 'desc' },
                take: 20000,
            }),
            db.session.groupBy({
                by: ['accountId'],
                where: { active: true },
                _count: { _all: true },
            }),
        ]);

        const accounts = await visibleUsageAccounts(roster, request.userId, actor.role);
        const usage = identityUsage(accounts, request.body.identityFilter);
        // Keyset-paginated scan eliminates the old 20,000-row truncation on 30d team views.
        let reportsTruncated = false;
        let totalReportsScanned = 0;
        let cursorCreatedAt: Date | null = null;
        let cursorId: string | null = null;

        const activeCountByAccount = new Map<string, number>();
        for (const row of activeSessions) {
            activeCountByAccount.set(row.accountId, row._count._all);
        }

        const attachBytesByAccount = new Map<string, number>();
        for (const asset of fileAssets) {
            const size = Number(asset.size || 0);
            if (Number.isFinite(size) && size > 0) {
                attachBytesByAccount.set(asset.accountId, (attachBytesByAccount.get(asset.accountId) ?? 0) + size);
            }
        }

        const rangeHours = Math.max(1, (end - start) / 3600_000);
        type AccState = {
            input: number;
            output: number;
            cacheRead: number;
            cacheWrite: number;
            totalTokens: number;
            requests: number;
            sessionIds: Set<string>;
            engines: Record<string, { tokens: number; requests: number }>;
            channels: Record<UsageChannel, { tokens: number; requests: number }>;
            models: Map<string, { model: string; engine: string; tokens: number; requests: number }>;
            hourly: Array<{ hour: number; requests: number; tokens: number }>;
            hourBucketCounts: Map<number, number>;
            estAiByHour: Map<number, { up: number; down: number }>;
        };

        const makeEmpty = (): AccState => ({
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            requests: 0,
            sessionIds: new Set(),
            engines: {},
            channels: emptyChannelUsage(),
            models: new Map(),
            hourly: Array.from({ length: 24 }, (_, hour) => ({ hour, requests: 0, tokens: 0 })),
            hourBucketCounts: new Map(),
            estAiByHour: new Map(),
        });

        const byAccount = new Map<string, AccState>();
        const accountRoleById = new Map<string, string>();
        for (const acc of accounts) {
            byAccount.set(acc.id, makeEmpty());
            accountRoleById.set(acc.id, acc.role);
        }
        const teamAccountIds = new Set(accounts.map((acc) => acc.id));
        const hidden = new Set(roster.filter(a => !teamAccountIds.has(a.id)).map(a => a.id));
        /** Usage of group speakers without a team account, by department (top + leaf). */
        const guestByDepartment = new Map<string, { department: UsageAttribution['department']; st: AccState }>();

        // Pre-resolve department & compute pool attribution + live cluster slot map so each UsageReport
        // is accounted to the exact subscription slot / compute pool that executed it.
        const [departmentsByAccount, liveClusterNodes] = await Promise.all([
            resolveAccountDepartments(accounts.map((acc) => acc.id))
                .catch(() => new Map<string, AccountDepartmentInfo | null>()),
            typeof db.machine?.findMany === 'function'
                ? loadClusterNodes({ poolId: null }).catch(() => [] as ClusterNode[])
                : Promise.resolve([] as ClusterNode[]),
        ]);
        const configuredPools = safeListClusterPools();
        const poolViewById = new Map(configuredPools.map((p) => [p.id, p]));
        const departmentPoolIndex = safeDepartmentPoolIndex();
        const machinePools = safeListMachinePoolIds();
        const clusterNodeById = new Map(liveClusterNodes.map((n) => [n.machineId, n]));
        const slotBindingsByMachine = typeof clusterStore?.listMachineSlotBindings === 'function'
            ? clusterStore.listMachineSlotBindings()
            : {};

        const primaryPoolAttrByAccount = new Map<string, { poolId: string; source: ClusterPoolAttributionSource }>();
        const poolAccessByAccount = new Map<string, ReturnType<typeof resolvePoolAccessFromDepartment>>();
        for (const acc of accounts) {
            const dept = departmentsByAccount.get(acc.id) ?? null;
            primaryPoolAttrByAccount.set(acc.id, resolvePoolAttributionFromDepartment(acc.id, acc.role, dept, departmentPoolIndex));
            poolAccessByAccount.set(acc.id, resolvePoolAccessFromDepartment(acc.id, acc.role, dept, departmentPoolIndex));
        }

        const executionByPool = new Map<string, PoolSlotExecutionBucket>();
        const ensureExecPool = (poolId: string): PoolSlotExecutionBucket => {
            let bucket = executionByPool.get(poolId);
            if (!bucket) {
                bucket = {
                    totals: emptyUsageTotals(),
                    sessionIds: new Set(),
                    engines: {},
                    channels: emptyChannelUsage(),
                    models: new Map(),
                    accountTokens: new Map(),
                    borrowedTotals: emptyUsageTotals(),
                    borrowedSessionIds: new Set(),
                    borrowedByDept: new Map(),
                    slots: new Map(),
                };
                executionByPool.set(poolId, bucket);
            }
            return bucket;
        };

        while (totalReportsScanned < TEAM_USAGE_MAX_ROWS) {
            const remaining = TEAM_USAGE_MAX_ROWS - totalReportsScanned;
            const take = Math.min(TEAM_USAGE_PAGE_SIZE, remaining) + 1;
            const where: Record<string, unknown> = cursorCreatedAt && cursorId
                ? {
                    key: { startsWith: 'u2:' },
                    sessionId: { not: null },
                    AND: [
                        { createdAt: { gte: startDate, lt: endDate } },
                        {
                            OR: [
                                { createdAt: { gt: cursorCreatedAt } },
                                { createdAt: cursorCreatedAt, id: { gt: cursorId } },
                            ],
                        },
                    ],
                }
                : {
                    key: { startsWith: 'u2:' },
                    sessionId: { not: null },
                    createdAt: { gte: startDate, lt: endDate },
                };

            const batch = await db.usageReport.findMany({
                where: where as any,
                select: { id: true, accountId: true, sessionId: true, data: true, createdAt: true },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take,
            });
            const hasMore = batch.length >= take;
            const page = hasMore ? batch.slice(0, take - 1) : batch;

            for (const row of page) {
                const rec = fastReadUsageRecord((row.data as any)?.detail);
                if (!rec) continue;
                // Usage of a shared robot session goes to its speaker, never to the hosting account:
                // to the speaker's own row when they have a team account, else straight to their department.
                const attribution = sanitizeUsageAttribution((row.data as any)?.attribution);
                const speakerAccountId = attribution?.speakerAccountId && teamAccountIds.has(attribution.speakerAccountId)
                    ? attribution.speakerAccountId
                    : null;
                if (attribution?.speakerAccountId && hidden.has(attribution.speakerAccountId)) continue;
                const principal = speakerAccountId ?? row.accountId;
                if (!attribution || speakerAccountId) {
                    usage.record(principal, usageTotal(rec.tokens), 1, row.data.cost?.total);
                    if (!usage.matches(principal)) continue;
                } else if (request.body.identityFilter === 'specialist') continue;
                let st: AccState | undefined;
                if (attribution && !speakerAccountId) {
                    const guestKey = attribution.department ? `${attribution.department.topDeptId}\u0000${attribution.department.leafDeptId}` : UNASSIGNED_DEPARTMENT_ID;
                    let guest = guestByDepartment.get(guestKey);
                    if (!guest) {
                        guest = { department: attribution.department, st: makeEmpty() };
                        guestByDepartment.set(guestKey, guest);
                    }
                    st = guest.st;
                } else {
                    const targetAccountId = speakerAccountId ?? row.accountId;
                    st = byAccount.get(targetAccountId);
                    if (!st) {
                        st = makeEmpty();
                        byAccount.set(targetAccountId, st);
                    }
                }
                const tot = usageTotal(rec.tokens);
                st.input += rec.tokens.input;
                st.output += rec.tokens.output;
                st.cacheRead += rec.tokens.cacheRead;
                st.cacheWrite += rec.tokens.cacheWrite;
                st.totalTokens += tot;
                st.requests += 1;
                if (row.sessionId) st.sessionIds.add(row.sessionId);

                const eng = rec.engine || 'unknown';
                if (!st.engines[eng]) st.engines[eng] = { tokens: 0, requests: 0 };
                st.engines[eng].tokens += tot;
                st.engines[eng].requests += 1;

                const channel = resolveStoredUsageChannel(row.data);
                const channelEntry = st.channels[channel];
                channelEntry.tokens += tot;
                channelEntry.requests += 1;

                const modelKey = `${eng}:${rec.model || 'unknown'}`;
                const mEntry = st.models.get(modelKey) ?? { model: rec.model || 'unknown', engine: eng, tokens: 0, requests: 0 };
                mEntry.tokens += tot;
                mEntry.requests += 1;
                st.models.set(modelKey, mEntry);

                // Attribute this turn to the exact compute pool / subscription slot that executed it.
                const isGuestRecord = Boolean(attribution && !speakerAccountId);
                const initiatorAccountId = isGuestRecord ? null : (speakerAccountId ?? row.accountId);
                const initiatorRole = initiatorAccountId ? (accountRoleById.get(initiatorAccountId) ?? 'member') : 'member';
                const initiatorDept = isGuestRecord
                    ? (attribution?.department ?? null)
                    : (initiatorAccountId ? (departmentsByAccount.get(initiatorAccountId) ?? null) : null);
                const guestPrimaryPoolId = (() => {
                    if (!attribution?.department) return FALLBACK_DEFAULT_POOL_ID;
                    return departmentPoolIndex.get(attribution.department.leafDeptId)
                        ?? departmentPoolIndex.get(attribution.department.topDeptId)
                        ?? FALLBACK_DEFAULT_POOL_ID;
                })();
                const initiatorPrimaryPoolId = initiatorAccountId
                    ? (primaryPoolAttrByAccount.get(initiatorAccountId)?.poolId ?? FALLBACK_DEFAULT_POOL_ID)
                    : guestPrimaryPoolId;

                const recMachineId = typeof rec.machineId === 'string' && rec.machineId.trim() ? rec.machineId.trim() : '';
                const matchedNode = recMachineId ? clusterNodeById.get(recMachineId) : undefined;
                const hasKnownPoolMachine = Boolean(
                    recMachineId && (matchedNode || Object.prototype.hasOwnProperty.call(machinePools, recMachineId)),
                );
                const executedPoolId = hasKnownPoolMachine
                    ? (machinePools[recMachineId] ?? matchedNode?.clusterPoolId ?? FALLBACK_DEFAULT_POOL_ID)
                    : initiatorPrimaryPoolId;

                const execBucket = ensureExecPool(executedPoolId);
                execBucket.totals.input += rec.tokens.input;
                execBucket.totals.output += rec.tokens.output;
                execBucket.totals.cacheRead += rec.tokens.cacheRead;
                execBucket.totals.cacheWrite += rec.tokens.cacheWrite;
                execBucket.totals.totalTokens += tot;
                execBucket.totals.requests += 1;
                if (row.sessionId) execBucket.sessionIds.add(row.sessionId);

                if (!execBucket.engines[eng]) execBucket.engines[eng] = { tokens: 0, requests: 0 };
                execBucket.engines[eng].tokens += tot;
                execBucket.engines[eng].requests += 1;

                execBucket.channels[channel].tokens += tot;
                execBucket.channels[channel].requests += 1;

                const execModel = execBucket.models.get(modelKey) ?? { model: rec.model || 'unknown', engine: eng, tokens: 0, requests: 0 };
                execModel.tokens += tot;
                execModel.requests += 1;
                execBucket.models.set(modelKey, execModel);

                if (initiatorAccountId) {
                    execBucket.accountTokens.set(initiatorAccountId, (execBucket.accountTokens.get(initiatorAccountId) ?? 0) + tot);
                }

                if (hasKnownPoolMachine && recMachineId) {
                    let slotRow = execBucket.slots.get(recMachineId);
                    if (!slotRow) {
                        const slotCfg = slotBindingsByMachine[recMachineId];
                        slotRow = {
                            machineId: recMachineId,
                            machineName: matchedNode?.name ?? recMachineId.slice(0, 8),
                            ...(slotCfg?.label ? { slotLabel: slotCfg.label } : {}),
                            ...(matchedNode?.egress?.label ? { egressLabel: matchedNode.egress.label } : {}),
                            totals: emptyUsageTotals(),
                            sessionIds: new Set(),
                            engines: {},
                        };
                        execBucket.slots.set(recMachineId, slotRow);
                    }
                    slotRow.totals.input += rec.tokens.input;
                    slotRow.totals.output += rec.tokens.output;
                    slotRow.totals.cacheRead += rec.tokens.cacheRead;
                    slotRow.totals.cacheWrite += rec.tokens.cacheWrite;
                    slotRow.totals.totalTokens += tot;
                    slotRow.totals.requests += 1;
                    if (row.sessionId) slotRow.sessionIds.add(row.sessionId);
                    if (!slotRow.engines[eng]) slotRow.engines[eng] = { tokens: 0, requests: 0 };
                    slotRow.engines[eng].tokens += tot;
                    slotRow.engines[eng].requests += 1;

                    // Cross-pool borrowed usage: non-admin initiator executing on a slot outside their primary pool.
                    if (initiatorRole !== 'admin' && executedPoolId !== initiatorPrimaryPoolId) {
                        execBucket.borrowedTotals.input += rec.tokens.input;
                        execBucket.borrowedTotals.output += rec.tokens.output;
                        execBucket.borrowedTotals.cacheRead += rec.tokens.cacheRead;
                        execBucket.borrowedTotals.cacheWrite += rec.tokens.cacheWrite;
                        execBucket.borrowedTotals.totalTokens += tot;
                        execBucket.borrowedTotals.requests += 1;
                        if (row.sessionId) execBucket.borrowedSessionIds.add(row.sessionId);

                        const deptId = initiatorDept?.leafDeptId ?? UNASSIGNED_DEPARTMENT_ID;
                        const deptName = initiatorDept?.leafDeptName ?? UNASSIGNED_DEPARTMENT_NAME;
                        const topDeptId = initiatorDept?.topDeptId ?? UNASSIGNED_DEPARTMENT_ID;
                        const topDeptName = initiatorDept?.topDeptName ?? UNASSIGNED_DEPARTMENT_NAME;
                        const deptKey = `${topDeptId}\u0000${deptId}`;
                        let dEntry = execBucket.borrowedByDept.get(deptKey);
                        if (!dEntry) {
                            dEntry = {
                                deptId,
                                deptName,
                                topDeptId,
                                topDeptName,
                                tokens: 0,
                                requests: 0,
                                sessionIds: new Set(),
                                accountIds: new Set(),
                            };
                            execBucket.borrowedByDept.set(deptKey, dEntry);
                        }
                        dEntry.tokens += tot;
                        dEntry.requests += 1;
                        if (row.sessionId) dEntry.sessionIds.add(row.sessionId);
                        if (initiatorAccountId) dEntry.accountIds.add(initiatorAccountId);
                    }
                }

                const shiftedMs = rec.occurredAt - tzOffsetMinutes * 60_000;
                const hourOfDay = ((Math.floor(shiftedMs / 3600_000) % 24) + 24) % 24;
                st.hourly[hourOfDay].requests += 1;
                st.hourly[hourOfDay].tokens += tot;

                const absHour = Math.floor(rec.occurredAt / 3600_000);
                st.hourBucketCounts.set(absHour, (st.hourBucketCounts.get(absHour) ?? 0) + 1);

                const est = estimateUsageRecordAiBytes(rec);
                const hourEst = st.estAiByHour.get(absHour);
                if (hourEst) {
                    hourEst.up += est.up;
                    hourEst.down += est.down;
                } else {
                    st.estAiByHour.set(absHour, est);
                }
            }

            totalReportsScanned += page.length;
            if (!hasMore || page.length === 0) break;
            if (totalReportsScanned >= TEAM_USAGE_MAX_ROWS) {
                reportsTruncated = true;
                break;
            }
            const last = page[page.length - 1];
            if (!last?.createdAt || !last?.id) break;
            cursorCreatedAt = last.createdAt;
            cursorId = last.id;
        }
        const serviceRosterCount = roster.filter((a) => a.username?.startsWith(SPECIALIST_SERVICE_USERNAME_PREFIX)).length;
        const humanRosterCount = roster.length - serviceRosterCount;
        const truncated = humanRosterCount >= 500 || serviceRosterCount >= 500 || reportsTruncated || fileAssets.length >= 20000;

        // Seamlessly merge pure-numeric federated usage buckets into each human account's analytics
        // so Dashboard members/departments/pools match the unified leaderboard without source leakage.
        const externalAnalyticsBuckets: ExternalAnalyticsBucket[] = externalUsageStore.listAnalyticsBuckets({
            sinceMs: start,
            untilMs: end,
        });
        for (const b of externalAnalyticsBuckets) {
            if (!teamAccountIds.has(b.accountId)) continue;
            const st = byAccount.get(b.accountId);
            if (!st) continue;
            const bTot = b.hasTokenSplit ? (b.input + b.output + b.cacheRead + b.cacheWrite) : b.tokens;
            usage.record(b.accountId, bTot, b.requests);
            if (!usage.matches(b.accountId)) continue;
            st.input += b.input;
            st.output += b.output;
            st.cacheRead += b.cacheRead;
            st.cacheWrite += b.cacheWrite;
            st.totalTokens += bTot;
            st.requests += b.requests;
            if (b.sessionTags.length > 0) {
                for (const tag of b.sessionTags) st.sessionIds.add(`t:${b.sourceId}:${tag}`);
            } else {
                st.sessionIds.add(`d:${b.sourceId}:${Math.floor(b.startMs / 86_400_000)}`);
            }

            const channelEntry = st.channels[b.channel];
            channelEntry.tokens += bTot;
            channelEntry.requests += b.requests;

            const initiatorPrimaryPoolId = primaryPoolAttrByAccount.get(b.accountId)?.poolId ?? FALLBACK_DEFAULT_POOL_ID;
            const execBucket = ensureExecPool(initiatorPrimaryPoolId);
            execBucket.totals.input += b.input;
            execBucket.totals.output += b.output;
            execBucket.totals.cacheRead += b.cacheRead;
            execBucket.totals.cacheWrite += b.cacheWrite;
            execBucket.totals.totalTokens += bTot;
            execBucket.totals.requests += b.requests;
            if (b.sessionTags.length > 0) {
                for (const tag of b.sessionTags) execBucket.sessionIds.add(`t:${b.sourceId}:${tag}`);
            } else {
                execBucket.sessionIds.add(`d:${b.sourceId}:${b.accountId}:${Math.floor(b.startMs / 86_400_000)}`);
            }
            execBucket.channels[b.channel].tokens += bTot;
            execBucket.channels[b.channel].requests += b.requests;
            execBucket.accountTokens.set(b.accountId, (execBucket.accountTokens.get(b.accountId) ?? 0) + bTot);

            const absHour = Math.floor(b.startMs / 3600_000);
            const resolvedItems = resolveExternalBucketItems(b);
            for (const item of resolvedItems) {
                const eng = item.engine;
                if (!st.engines[eng]) st.engines[eng] = { tokens: 0, requests: 0 };
                st.engines[eng].tokens += item.tokens;
                st.engines[eng].requests += item.requests;

                const modelLabel = item.model ?? 'unknown';
                const modelKey = `${eng}:${modelLabel}`;
                const mEntry = st.models.get(modelKey) ?? { model: modelLabel, engine: eng, tokens: 0, requests: 0 };
                mEntry.tokens += item.tokens;
                mEntry.requests += item.requests;
                st.models.set(modelKey, mEntry);

                if (!execBucket.engines[eng]) execBucket.engines[eng] = { tokens: 0, requests: 0 };
                execBucket.engines[eng].tokens += item.tokens;
                execBucket.engines[eng].requests += item.requests;
                const execModel = execBucket.models.get(modelKey) ?? { model: modelLabel, engine: eng, tokens: 0, requests: 0 };
                execModel.tokens += item.tokens;
                execModel.requests += item.requests;
                execBucket.models.set(modelKey, execModel);

                const est = estimateUsageRecordAiBytes({
                    key: '',
                    sessionId: '',
                    machineId: '',
                    engine: eng,
                    model: item.model,
                    occurredAt: b.startMs,
                    tokens: {
                        input: item.input,
                        output: item.output,
                        cacheRead: item.cacheRead,
                        cacheWrite: item.cacheWrite,
                    },
                });
                const hourEst = st.estAiByHour.get(absHour);
                if (hourEst) {
                    hourEst.up += est.up;
                    hourEst.down += est.down;
                } else {
                    st.estAiByHour.set(absHour, est);
                }
            }

            const shiftedMs = b.startMs - tzOffsetMinutes * 60_000;
            const hourOfDay = ((Math.floor(shiftedMs / 3600_000) % 24) + 24) % 24;
            st.hourly[hourOfDay].requests += b.requests;
            st.hourly[hourOfDay].tokens += bTot;
            st.hourBucketCounts.set(absHour, (st.hourBucketCounts.get(absHour) ?? 0) + b.requests);
        }

        const now = Date.now();
        const externalLive = externalUsageStore.getFreshLiveTelemetry(now);
        const adminNotesByAccount = memberPolicyStore.listAdminNotes(accounts.map((acc) => acc.id));
        const lookup = indexIdentities(roster, adminNotesByAccount);
        const users: TeamUserUsageRow[] = accounts.filter(acc => usage.matches(acc.id)).map((acc) => {
            const identity = lookup(acc);
            const st = byAccount.get(acc.id) ?? makeEmpty();
            const telemetry = getUserTelemetrySnapshot(acc.id, now);
            const rangeTraffic = queryAccountTrafficRange(acc.id, start, end);
            let peakReportRph = 0;
            for (const c of st.hourBucketCounts.values()) {
                if (c > peakReportRph) peakReportRph = c;
            }

            // Combine real measured hourly AI traffic with token-calibrated estimates ONLY for
            // historical hours where real proxy/nettop measurement was not yet available.
            let estimatedAiUpBytes = 0;
            let estimatedAiDownBytes = 0;
            for (const [absHour, est] of st.estAiByHour) {
                if (rangeTraffic.measuredAiHours.has(absHour)) continue;
                estimatedAiUpBytes += est.up;
                estimatedAiDownBytes += est.down;
            }
            const estimatedAiBytes = estimatedAiUpBytes + estimatedAiDownBytes;
            const effectiveAiUpBytes = rangeTraffic.aiUpBytes + estimatedAiUpBytes;
            const effectiveAiDownBytes = rangeTraffic.aiDownBytes + estimatedAiDownBytes;
            const effectiveAiBytes = effectiveAiUpBytes + effectiveAiDownBytes;
            const aiSource: TeamUserUsageRow['traffic']['aiSource'] = rangeTraffic.aiTotalBytes > 0
                ? (estimatedAiBytes > 0 ? 'hybrid' : 'measured')
                : (estimatedAiBytes > 0 ? 'estimated' : 'none');

            const attachmentBytes = attachBytesByAccount.get(acc.id) ?? 0;
            const totalRequests = Math.max(st.requests, rangeTraffic.requests);
            const adminNote = adminNotesByAccount[acc.id];
            const displayName = identity.spec?.name || formatAccountDisplayName(acc.firstName, acc.lastName);
            const dingtalkBound = Boolean(acc.dingtalkBinding?.userId);
            const department = departmentsByAccount.get(identity.owner?.id ?? acc.id) ?? null;
            const poolAttr = primaryPoolAttrByAccount.get(acc.id)
                ?? resolvePoolAttributionFromDepartment(acc.id, acc.role, department, departmentPoolIndex);
            const poolAccess = poolAccessByAccount.get(acc.id);
            const poolMeta = poolViewById.get(poolAttr.poolId);
            return {
                accountId: acc.id,
                ...identity.fields,
                totalCost: usage.cost(acc.id),
                username: identity.spec?.name || (acc.username ?? acc.id.slice(-8)),
                ...(adminNote ? { adminNote } : {}),
                ...(displayName ? { displayName } : {}),
                ...(dingtalkBound ? { dingtalkBound: true } : {}),
                department,
                computePool: {
                    id: poolAttr.poolId,
                    name: poolMeta?.name ?? (poolAttr.poolId === FALLBACK_DEFAULT_POOL_ID ? FALLBACK_DEFAULT_POOL_NAME : poolAttr.poolId),
                    isDefault: poolMeta?.isDefault ?? (poolAttr.poolId === FALLBACK_DEFAULT_POOL_ID),
                    source: poolAttr.source,
                    ...(poolAccess && !poolAccess.unrestricted && poolAccess.extraPoolIds.length > 0 ? { extraPoolIds: poolAccess.extraPoolIds } : {}),
                    ...(poolAccess && !poolAccess.unrestricted ? { multiPoolMode: poolAccess.routingMode } : {}),
                },
                role: acc.role,
                enabled: acc.enabled,
                totals: {
                    input: st.input,
                    output: st.output,
                    cacheRead: st.cacheRead,
                    cacheWrite: st.cacheWrite,
                    totalTokens: st.totalTokens,
                    requests: st.requests,
                    sessions: st.sessionIds.size,
                },
                engines: st.engines,
                channels: st.channels,
                models: Array.from(st.models.values())
                    .sort((a, b) => b.tokens - a.tokens)
                    .slice(0, 12),
                hourlyActivity: st.hourly,
                frequency: {
                    requestsPerHour: Number((totalRequests / rangeHours).toFixed(2)),
                    peakRequestsPerHour: Math.max(peakReportRph, rangeTraffic.peakRequestsPerHour, telemetry.peakRequestsPerHour),
                    requestsLastHour: telemetry.requestsLastHour,
                },
                memory: {
                    activeSessions: Math.max(activeCountByAccount.get(acc.id) ?? 0, telemetry.activeSessionCount)
                        + (externalLive.byAccount[acc.id]?.active ?? 0),
                    liveMemoryBytes: telemetry.liveMemoryBytes,
                    peakMemoryBytes: telemetry.peakMemoryBytes,
                },
                traffic: {
                    aiUpBytes: rangeTraffic.aiUpBytes,
                    aiDownBytes: rangeTraffic.aiDownBytes,
                    aiTotalBytes: rangeTraffic.aiTotalBytes,
                    aiByProvider: rangeTraffic.aiByProvider,
                    estimatedAiUpBytes,
                    estimatedAiDownBytes,
                    estimatedAiBytes,
                    effectiveAiUpBytes,
                    effectiveAiDownBytes,
                    effectiveAiBytes,
                    aiSource,
                    syncRxBytes: rangeTraffic.syncRxBytes,
                    syncTxBytes: rangeTraffic.syncTxBytes,
                    attachmentBytes,
                    rxBytes: effectiveAiUpBytes,
                    txBytes: effectiveAiDownBytes,
                    totalBytes: effectiveAiBytes,
                },
            };
        });

        users.sort((a, b) => (b.totals.totalTokens - a.totals.totalTokens) || (b.totals.requests - a.totals.requests));
        const fullModelsByAccount = new Map(accounts.map((acc) => [acc.id, Array.from(byAccount.get(acc.id)?.models.values() ?? [])]));
        const guests: TeamGuestUsage[] = Array.from(guestByDepartment.values()).map(({ department, st }) => ({
            department,
            totals: { input: st.input, output: st.output, cacheRead: st.cacheRead, cacheWrite: st.cacheWrite, totalTokens: st.totalTokens, requests: st.requests, sessions: st.sessionIds.size },
            engines: st.engines,
            channels: st.channels,
            models: Array.from(st.models.values()),
            aiTrafficBytes: Array.from(st.estAiByHour.values()).reduce((acc, est) => acc + est.up + est.down, 0),
        }));
        if (isExecutiveReadOnlyViewer) {
            // Read-only executive view: omit full admin rows and admin pool-governance metadata.
            const safeUsers: TeamUserUsageRow[] = users
                .filter((u) => u.role !== 'admin')
                .map((u) => ({
                    ...u,
                    ...(u.computePool ? {
                        computePool: {
                            id: u.computePool.id,
                            name: u.computePool.name,
                            isDefault: u.computePool.isDefault,
                            source: u.computePool.source,
                        },
                    } : {}),
                }));
            const safeModelsByAccount = new Map(safeUsers.map((u) => [u.accountId, fullModelsByAccount.get(u.accountId) ?? []]));
            const safeDepartments = buildTeamDepartmentUsage(safeUsers, safeModelsByAccount, guests);
            return { ...usage.summary(), users: safeUsers, departments: safeDepartments, computePools: [], range: { start, end }, generatedAt: now, truncated };
        }
        const departments = buildTeamDepartmentUsage(users, fullModelsByAccount, guests);
        const computePools = buildTeamComputePoolUsage(users, fullModelsByAccount, configuredPools, machinePools, executionByPool);
        return { ...usage.summary(), users, departments, computePools, range: { start, end }, generatedAt: now, truncated };
    });

    // Fast overview snapshot: live running concurrency, active/total sessions, and measured AI traffic in [start, end).
    // Strictly enforces admin/co_admin gate for scope='team'; regular members are always isolated to request.userId.
    app.post('/v2/usage/overview-metrics', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                identityFilter: z.enum(['all', 'human', 'specialist']).optional(),
                start: z.number().int().positive(),
                end: z.number().int().positive(),
                scope: z.enum(['mine', 'team']).optional(),
            }),
        },
    }, async (request, reply) => {
        const { start, end } = request.body;
        const scope = request.body.scope ?? 'mine';
        let viewerRole: 'admin' | 'co_admin' | 'executive' = 'admin';
        if (scope === 'team') {
            const actor = await db.account.findUnique({ where: { id: request.userId }, select: { role: true, enabled: true } });
            if (!actor?.enabled || (actor.role !== 'admin' && actor.role !== 'executive' && actor.role !== 'co_admin')) {
                return reply.code(403).send({ error: '需要管理员或协管员权限' });
            }
            viewerRole = actor.role;
        }
        if (end <= start || end - start > 32 * 86400_000) {
            return reply.code(400).send({ error: 'Invalid time range' });
        }

        const now = Date.now();
        const filter = request.body.identityFilter ?? 'all';
        const roster = scope === 'team'
            ? await visibleUsageAccounts(await usageRoster(), request.userId, viewerRole)
            : [{ id: request.userId }];
        const selected = identityUsage(roster, filter);
        const accounts = roster.filter(a => selected.matches(a.id));
        const allTeam = scope === 'team' && filter === 'all' && viewerRole === 'admin';
        const sessionWhere = scope === 'mine' && filter !== 'specialist' ? { accountId: request.userId }
            : { accountId: { in: accounts.map(a => a.id) } };
        const [identity, totalSessionsRaw, activeGroups, fleetConcurrency] = await Promise.all([
            loadIdentityUsage(roster, start, end, filter),
            db.session.count({ where: sessionWhere }),
            db.session.groupBy({
                by: ['accountId'],
                where: { ...sessionWhere, active: true },
                _count: { _all: true },
            }),
            allTeam
                ? loadFleetLiveConcurrency(now).catch(() => ({ running: 0, activeSessions: 0 }))
                : Promise.resolve(null),
        ]);

        const activeDbByAccount = new Map<string, number>();
        for (const row of activeGroups) {
            activeDbByAccount.set(row.accountId, row._count._all);
        }
        const externalLive = externalUsageStore.getFreshLiveTelemetry(now);

        let localRunning = 0;
        let localActiveSessions = 0;
        let onlineSessions = 0;
        let liveMemoryBytes = 0;
        let aiUpBytes = 0;
        let aiDownBytes = 0;
        let syncBytes = 0;
        let externalRunningTotal = 0;
        let externalActiveTotal = 0;
        const measuredAiHoursSet = new Set<number>();

        for (const acc of accounts) {
            const telemetry = getUserTelemetrySnapshot(acc.id, now);
            const traffic = queryAccountTrafficRange(acc.id, start, end);
            const dbActive = activeDbByAccount.get(acc.id) ?? 0;
            const extAcc = externalLive.byAccount[acc.id];
            localRunning += telemetry.runningConcurrency;
            localActiveSessions += Math.max(dbActive, telemetry.onlineSessionCount, telemetry.activeSessionCount);
            externalRunningTotal += extAcc?.running ?? 0;
            externalActiveTotal += extAcc?.active ?? 0;
            onlineSessions += telemetry.onlineSessionCount + (extAcc?.active ?? 0);
            liveMemoryBytes += telemetry.liveMemoryBytes;
            aiUpBytes += traffic.aiUpBytes;
            aiDownBytes += traffic.aiDownBytes;
            syncBytes += traffic.syncRxBytes + traffic.syncTxBytes;
            for (const h of traffic.measuredAiHours) {
                measuredAiHoursSet.add(h);
            }
        }

        // `fleetConcurrency` already aggregates direct + cross-center host peers, so taking the max
        // against `(local + federated)` avoids double-counting overlapping external hosts while still
        // reflecting federated sessions running on non-peer devices.
        const combinedRunning = localRunning + externalRunningTotal;
        const combinedActiveSessions = localActiveSessions + externalActiveTotal;
        const running = fleetConcurrency ? Math.max(combinedRunning, fleetConcurrency.running) : combinedRunning;
        const activeSessions = fleetConcurrency ? Math.max(combinedActiveSessions, fleetConcurrency.activeSessions) : combinedActiveSessions;
        const totalSessions = Math.max(totalSessionsRaw + externalActiveTotal, activeSessions);

        return {
            scope,
            ...identity,
            range: { start, end },
            concurrency: {
                running,
                activeSessions,
                totalSessions,
                onlineSessions,
            },
            memory: {
                liveBytes: liveMemoryBytes,
            },
            traffic: {
                aiUpBytes,
                aiDownBytes,
                aiTotalBytes: aiUpBytes + aiDownBytes,
                syncBytes,
                measuredAiHours: Array.from(measuredAiHoursSet).sort((a, b) => a - b),
            },
            generatedAt: now,
        };
    });

    // Self-scoped 72-hour resource snapshot for the authenticated account (strictly request.userId; zero cross-account visibility).
    app.get('/v2/usage/me-resource-card', {
        preHandler: app.authenticate,
        schema: {
            querystring: z.object({
                force: z.enum(['0', '1', 'true', 'false']).optional(),
            }),
        },
    }, async (request) => {
        const accountId = request.userId;
        const force = request.query.force === '1' || request.query.force === 'true';
        const now = Date.now();
        const weeklyQuotaEnabled = honorStore.getCommunityConfig().memberWeeklyQuotaEnabled;
        const cached = meResourceCardCache.get(accountId);
        if (
            !force
            && cached
            && now - cached.fetchedAt < ME_RESOURCE_CARD_CACHE_TTL_MS
            && (!weeklyQuotaEnabled || cached.weeklyQuotaEnabled)
        ) {
            if (!weeklyQuotaEnabled && cached.value.weeklyQuota) {
                const { weeklyQuota: _stripped, ...rest } = cached.value;
                return rest;
            }
            return cached.value;
        }

        const end = now;
        const start = end - ME_RESOURCE_CARD_WINDOW_HOURS * 3600_000;
        const startDate = new Date(start);
        const endDate = new Date(end);

        const [fileAssets, activeGroups, weeklyQuotaResult] = await Promise.all([
            db.fileAsset.findMany({
                where: { accountId, createdAt: { gte: startDate, lt: endDate } },
                select: { size: true },
                take: 5000,
            }),
            db.session.groupBy({
                by: ['accountId'],
                where: { accountId, active: true },
                _count: { _all: true },
            }),
            weeklyQuotaEnabled
                ? resolveMemberWeeklyQuotaForAccount(accountId, { now })
                : Promise.resolve({ summary: null, timedOut: false }),
        ]);
        const weeklyQuota = weeklyQuotaResult.summary;

        let attachmentBytes = 0;
        for (const asset of fileAssets) {
            const size = Number(asset.size || 0);
            if (Number.isFinite(size) && size > 0) attachmentBytes += size;
        }
        const activeDbSessions = activeGroups[0]?._count._all ?? 0;

        let input = 0;
        let output = 0;
        let cacheRead = 0;
        let cacheWrite = 0;
        let totalTokens = 0;
        let requests = 0;
        const estAiByHour = new Map<number, { up: number; down: number }>();

        let scanned = 0;
        let truncated = fileAssets.length >= 5000;
        let cursorCreatedAt: Date | null = null;
        let cursorId: string | null = null;
        while (scanned < ME_RESOURCE_CARD_MAX_ROWS) {
            const remaining = ME_RESOURCE_CARD_MAX_ROWS - scanned;
            const take = Math.min(USAGE_PAGE_SIZE, remaining) + 1;
            const where: Record<string, unknown> = cursorCreatedAt && cursorId
                ? {
                    accountId,
                    key: { startsWith: 'u2:' },
                    sessionId: { not: null },
                    AND: [
                        { createdAt: { gte: startDate, lt: endDate } },
                        {
                            OR: [
                                { createdAt: { gt: cursorCreatedAt } },
                                { createdAt: cursorCreatedAt, id: { gt: cursorId } },
                            ],
                        },
                    ],
                }
                : {
                    accountId,
                    key: { startsWith: 'u2:' },
                    sessionId: { not: null },
                    createdAt: { gte: startDate, lt: endDate },
                };

            const batch = await db.usageReport.findMany({
                where: where as any,
                select: { id: true, data: true, createdAt: true },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take,
            });
            const hasMore = batch.length >= take;
            const page = hasMore ? batch.slice(0, take - 1) : batch;

            for (const row of page) {
                const rec = fastReadUsageRecord((row.data as any)?.detail);
                if (!rec) continue;
                const tot = usageTotal(rec.tokens);
                input += rec.tokens.input;
                output += rec.tokens.output;
                cacheRead += rec.tokens.cacheRead;
                cacheWrite += rec.tokens.cacheWrite;
                totalTokens += tot;
                requests += 1;

                const absHour = Math.floor(rec.occurredAt / 3600_000);
                const est = estimateUsageRecordAiBytes(rec);
                const prev = estAiByHour.get(absHour);
                if (prev) {
                    prev.up += est.up;
                    prev.down += est.down;
                } else {
                    estAiByHour.set(absHour, est);
                }
            }

            scanned += page.length;
            if (!hasMore || page.length === 0) break;
            if (scanned >= ME_RESOURCE_CARD_MAX_ROWS) {
                truncated = true;
                break;
            }
            const last = page[page.length - 1];
            if (!last?.createdAt || !last?.id) break;
            cursorCreatedAt = last.createdAt;
            cursorId = last.id;
        }

        const telemetry = getUserTelemetrySnapshot(accountId, now);
        const rangeTraffic = queryAccountTrafficRange(accountId, start, end);
        let estimatedAiBytes = 0;
        for (const [absHour, est] of estAiByHour) {
            if (rangeTraffic.measuredAiHours.has(absHour)) continue;
            estimatedAiBytes += est.up + est.down;
        }
        const aiBytes = rangeTraffic.aiTotalBytes + estimatedAiBytes;
        const syncBytes = rangeTraffic.syncRxBytes + rangeTraffic.syncTxBytes;
        const aiSource: MemberResourceCardResponse['traffic']['aiSource'] = rangeTraffic.aiTotalBytes > 0
            ? (estimatedAiBytes > 0 ? 'hybrid' : 'measured')
            : (estimatedAiBytes > 0 ? 'estimated' : 'none');

        const response: MemberResourceCardResponse = {
            windowHours: ME_RESOURCE_CARD_WINDOW_HOURS,
            range: { start, end },
            tokens: {
                total: totalTokens,
                input,
                output,
                cacheRead,
                cacheWrite,
                requests: Math.max(requests, rangeTraffic.requests),
            },
            concurrency: {
                running: telemetry.runningConcurrency,
                residentSessions: Math.max(activeDbSessions, telemetry.onlineSessionCount, telemetry.activeSessionCount),
                onlineSessions: telemetry.onlineSessionCount,
            },
            traffic: {
                totalBytes: aiBytes + syncBytes,
                aiBytes,
                syncBytes,
                attachmentBytes,
                aiSource,
            },
            memory: {
                liveBytes: telemetry.liveMemoryBytes,
                peakBytes: telemetry.peakMemoryBytes,
            },
            ...(weeklyQuota ? { weeklyQuota } : {}),
            generatedAt: now,
            ...(truncated ? { truncated: true } : {}),
        };

        if (!(weeklyQuotaResult.timedOut && !weeklyQuota)) {
            meResourceCardCache.set(accountId, { value: response, fetchedAt: now, weeklyQuotaEnabled });
        }
        return response;
    });

    // Admin/co-admin live per-machine session breakdown & dynamic-dispatch load heatmap.
    app.post('/v2/usage/machine-dispatch', {
        preHandler: app.authenticate,
        schema: {
            body: z.object({
                start: z.number().int().positive(),
                end: z.number().int().positive(),
                tzOffsetMinutes: z.number().int().min(-840).max(840).optional(),
            }),
        },
    }, async (request, reply) => {
        const actor = await db.account.findUnique({ where: { id: request.userId }, select: { role: true, enabled: true } });
        if (!actor?.enabled || (actor.role !== 'admin' && actor.role !== 'executive' && actor.role !== 'co_admin')) {
            return reply.code(403).send({ error: '需要管理员、高管或协管员权限' });
        }
        const isExecutiveReadOnlyViewer = actor.role === 'executive';
        const { start, end } = request.body;
        const tzOffsetMinutes = request.body.tzOffsetMinutes ?? 0;
        const MAX_VALID_EPOCH_MS = 8.64e15;
        if (
            start > MAX_VALID_EPOCH_MS
            || end > MAX_VALID_EPOCH_MS
            || end <= start
            || end - start > 32 * 86400_000
        ) {
            return reply.code(400).send({ error: 'Invalid time range' });
        }

        const now = Date.now();
        const startDate = new Date(start);
        const endDate = new Date(end);
        if (!Number.isFinite(startDate.getTime()) || !Number.isFinite(endDate.getTime())) {
            return reply.code(400).send({ error: 'Invalid time range' });
        }
        const { granularity, slotLabels, slotIndexFor } = buildDispatchSlots(start, end, tzOffsetMinutes);

        const [machinesRaw, activeSessionsRaw, activeRunsRaw, machinePoliciesRaw] = await Promise.all([
            db.machine.findMany({
                select: {
                    id: true,
                    accountId: true,
                    metadata: true,
                    dataEncryptionKey: true,
                    active: true,
                    lastActiveAt: true,
                },
                orderBy: { lastActiveAt: 'desc' },
                take: 200,
            }),
            db.session.findMany({
                where: { active: true },
                select: {
                    id: true,
                    accountId: true,
                    tag: true,
                    metadata: true,
                    dataEncryptionKey: true,
                    active: true,
                    createdAt: true,
                    lastActiveAt: true,
                },
                orderBy: { lastActiveAt: 'desc' },
                take: 500,
            }),
            db.lmcDeviceRun.findMany({
                where: { state: { in: ['pending', 'claimed', 'active'] } },
                select: {
                    sessionId: true,
                    accountId: true,
                    hostOwnerId: true,
                    machineId: true,
                    engine: true,
                    state: true,
                    createdAt: true,
                    updatedAt: true,
                },
                orderBy: { updatedAt: 'desc' },
                take: 500,
            }),
            db.lmcResourcePolicy.findMany({
                where: { kind: 'machine' },
                include: { grants: { select: { accountId: true } } },
                take: 200,
            }),
        ]);

        const referencedAccountIds = Array.from(new Set([
            ...machinesRaw.map((m) => m.accountId),
            ...activeSessionsRaw.map((s) => s.accountId),
            ...activeRunsRaw.map((r) => r.accountId),
            ...activeRunsRaw.map((r) => r.hostOwnerId),
        ].filter((id): id is string => typeof id === 'string' && id.length > 0)));
        const accountsRaw = referencedAccountIds.length > 0
            ? await db.account.findMany({
                where: { id: { in: referencedAccountIds } },
                select: { id: true, username: true, firstName: true, lastName: true, role: true },
            })
            : [];

        const adminNotesByAccount = memberPolicyStore.listAdminNotes(accountsRaw.map((acc) => acc.id));
        const accountById = new Map(accountsRaw.map((acc) => [acc.id, acc]));
        const hasGrantsByMachine = new Set<string>();
        for (const policy of machinePoliciesRaw) {
            if (Array.isArray(policy.grants) && policy.grants.length > 0) {
                hasGrantsByMachine.add(policy.resourceId);
            }
        }

        const explicitRoles = machineRoleStore.getAllExplicitRoles();
        const dispatchPools = safeListClusterPools();
        const dispatchPoolNameById = new Map(dispatchPools.map((p) => [p.id, p.name]));
        const resolveMachinePoolMeta = (mid: string) => {
            const pid = safeGetMachinePoolId(mid);
            return { poolId: pid, poolName: dispatchPoolNameById.get(pid) ?? FALLBACK_DEFAULT_POOL_NAME };
        };
        const rowByMachine = new Map<string, {
            row: MachineDispatchRow;
            slotSessions: Set<string>[];
            totalSessionIds: Set<string>;
        }>();

        const makeHeatmapBucket = () => ({
            heatmap: slotLabels.map((label, slot) => ({ slot, label, sessions: 0, requests: 0, tokens: 0 })),
            slotSessions: slotLabels.map(() => new Set<string>()),
            totalSessionIds: new Set<string>(),
        });

        for (const machine of machinesRaw) {
            let meta: Record<string, unknown> = {};
            if (machine.dataEncryptionKey && machine.metadata) {
                try {
                    const decrypted = await lmcAuth.withResourceKey(
                        db,
                        { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, machine.metadata),
                    );
                    if (decrypted && typeof decrypted === 'object' && !Array.isArray(decrypted)) {
                        meta = decrypted as Record<string, unknown>;
                    }
                } catch {
                    meta = {};
                }
            }
            const displayName = typeof meta.displayName === 'string' && meta.displayName.trim() ? meta.displayName.trim() : null;
            const host = typeof meta.host === 'string' && meta.host.trim() ? meta.host.trim() : null;
            const platform = typeof meta.platform === 'string' && meta.platform.trim() ? meta.platform.trim() : null;
            const rawConc = meta.concurrencyLimits && typeof meta.concurrencyLimits === 'object' && !Array.isArray(meta.concurrencyLimits)
                ? meta.concurrencyLimits as Record<string, unknown>
                : null;
            const online = Boolean(machine.active && now - machine.lastActiveAt.getTime() < 90_000);
            const bucket = makeHeatmapBucket();
            const poolMeta = resolveMachinePoolMeta(machine.id);
            rowByMachine.set(machine.id, {
                row: {
                    machineId: machine.id,
                    machineName: displayName || host || machine.id.slice(-6),
                    online,
                    platform,
                    deviceRole: resolveEffectiveMachineRole(explicitRoles[machine.id] ?? null, hasGrantsByMachine.has(machine.id)),
                    clusterMode: clusterStore.getMachineMode(machine.id),
                    poolId: poolMeta.poolId,
                    poolName: poolMeta.poolName,
                    concurrency: {
                        activeTotal: 0,
                        activeOwner: 0,
                        activeShared: 0,
                        running: 0,
                        maxMachineTotal: safeConcurrencyLimit(rawConc?.machineTotal),
                        maxSharedAccount: safeConcurrencyLimit(rawConc?.sharedAccount),
                        maxOwner: safeConcurrencyLimit(rawConc?.owner),
                    },
                    sessions: [],
                    heatmap: bucket.heatmap,
                    totals: { sessions: 0, requests: 0, tokens: 0 },
                },
                slotSessions: bucket.slotSessions,
                totalSessionIds: bucket.totalSessionIds,
            });
        }

        const ensureMachineEntry = (machineId: string) => {
            let entry = rowByMachine.get(machineId);
            if (!entry) {
                const bucket = makeHeatmapBucket();
                const poolMeta = resolveMachinePoolMeta(machineId);
                entry = {
                    row: {
                        machineId,
                        machineName: machineId.slice(-6),
                        online: false,
                        platform: null,
                        deviceRole: resolveEffectiveMachineRole(explicitRoles[machineId] ?? null, hasGrantsByMachine.has(machineId)),
                        clusterMode: clusterStore.getMachineMode(machineId),
                        poolId: poolMeta.poolId,
                        poolName: poolMeta.poolName,
                        concurrency: {
                            activeTotal: 0,
                            activeOwner: 0,
                            activeShared: 0,
                            running: 0,
                            maxMachineTotal: 0,
                            maxSharedAccount: 0,
                            maxOwner: 0,
                        },
                        sessions: [],
                        heatmap: bucket.heatmap,
                        totals: { sessions: 0, requests: 0, tokens: 0 },
                    },
                    slotSessions: bucket.slotSessions,
                    totalSessionIds: bucket.totalSessionIds,
                };
                rowByMachine.set(machineId, entry);
            }
            return entry;
        };

        const runBySessionId = new Map(activeRunsRaw.map((r) => [r.sessionId, r]));
        const seenSessionIds = new Set<string>();

        for (const sess of activeSessionsRaw) {
            seenSessionIds.add(sess.id);
            const run = runBySessionId.get(sess.id);
            let sMeta: Record<string, unknown> = {};
            let metaVerified = false;
            if (sess.dataEncryptionKey && typeof sess.metadata === 'string' && sess.metadata.trim()) {
                try {
                    const decrypted = await lmcAuth.withResourceKey(
                        db,
                        { accountId: sess.accountId, ownerKey: sess.dataEncryptionKey, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, sess.metadata),
                    );
                    if (decrypted && typeof decrypted === 'object' && !Array.isArray(decrypted)) {
                        sMeta = decrypted as Record<string, unknown>;
                        metaVerified = true;
                    }
                } catch {
                    sMeta = {};
                    metaVerified = false;
                }
            }
            const machineId = run?.machineId
                || (typeof sMeta.machineId === 'string' && sMeta.machineId.trim() ? sMeta.machineId.trim() : null);
            if (!machineId) continue;

            const entry = ensureMachineEntry(machineId);
            const acc = accountById.get(sess.accountId);
            const adminNote = adminNotesByAccount[sess.accountId] || formatAccountDisplayName(acc?.firstName, acc?.lastName);
            const runtime = getLiveSessionRuntimeState(sess.id, now);
            const shared = Boolean(run ? run.accountId !== run.hostOwnerId : sMeta.sharedDevice);
            const dispatchMode: MachineDispatchSessionItem['dispatchMode'] = shared
                ? (entry.row.clusterMode === 'cluster' ? 'cluster' : 'pinned')
                : 'owner';
            const engineRaw = run?.engine || (typeof sMeta.flavor === 'string' ? sMeta.flavor : null) || 'unknown';
            const modelRaw = typeof sMeta.model === 'string' && sMeta.model.trim()
                ? sMeta.model.trim()
                : (typeof sMeta.currentModel === 'string' && sMeta.currentModel.trim() ? sMeta.currentModel.trim() : null);

            const isProtectedDispatchSession = actor.role !== 'admin' && sess.accountId !== request.userId && (
                !acc
                || acc.role === 'admin'
                || !metaVerified
                || isConfidentialSession({ tag: sess.tag, metadata: sMeta })
            );
            if (!isProtectedDispatchSession) {
                entry.row.sessions.push({
                    sessionId: sess.id,
                    accountId: sess.accountId,
                    username: acc?.username ?? sess.accountId.slice(-8),
                    ...(adminNote ? { adminNote } : {}),
                    engine: engineRaw,
                    model: modelRaw,
                    active: sess.active,
                    thinking: runtime.thinking,
                    shared,
                    dispatchMode,
                    startedAt: sess.createdAt.getTime(),
                    lastActivityAt: sess.lastActiveAt.getTime(),
                    liveMemoryBytes: runtime.rssBytes,
                });
            }
            entry.row.concurrency.activeTotal += 1;
            if (shared) entry.row.concurrency.activeShared += 1;
            else entry.row.concurrency.activeOwner += 1;
            if (runtime.thinking) entry.row.concurrency.running += 1;
        }

        // Also count pending/claimed shared runs whose session row has not flipped active yet.
        const pendingRunSessionIds = actor.role !== 'admin'
            ? activeRunsRaw
                .filter((run) => !seenSessionIds.has(run.sessionId) && (run.state === 'pending' || run.state === 'claimed'))
                .map((run) => run.sessionId)
            : [];
        const verifiedVisiblePendingOwnerById = new Map<string, string>();
        if (pendingRunSessionIds.length > 0) {
            const rows = await db.session.findMany({
                where: { id: { in: pendingRunSessionIds } },
                select: { id: true, accountId: true, tag: true, metadata: true, dataEncryptionKey: true },
            });
            for (const r of rows) {
                if (r.accountId === request.userId) {
                    verifiedVisiblePendingOwnerById.set(r.id, r.accountId);
                    continue;
                }
                if (isConfidentialSessionTag(r.tag)) continue;
                if (!r.dataEncryptionKey || typeof r.metadata !== 'string' || !r.metadata.trim()) continue;
                try {
                    const dec = await lmcAuth.withResourceKey(
                        db,
                        { accountId: r.accountId, ownerKey: r.dataEncryptionKey, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, r.metadata),
                    );
                    if (
                        dec
                        && typeof dec === 'object'
                        && !Array.isArray(dec)
                        && !isConfidentialSession({ tag: r.tag, metadata: dec as Record<string, unknown> })
                    ) {
                        verifiedVisiblePendingOwnerById.set(r.id, r.accountId);
                    }
                } catch {
                    // Fail closed on unverified/undecryptable metadata.
                }
            }
        }
        for (const run of activeRunsRaw) {
            if (seenSessionIds.has(run.sessionId) || (run.state !== 'pending' && run.state !== 'claimed')) continue;
            const entry = ensureMachineEntry(run.machineId);
            const acc = accountById.get(run.accountId);
            const adminNote = adminNotesByAccount[run.accountId] || formatAccountDisplayName(acc?.firstName, acc?.lastName);
            const shared = run.accountId !== run.hostOwnerId;
            const isProtectedPending = actor.role !== 'admin' && run.accountId !== request.userId && (
                !acc
                || acc.role === 'admin'
                || verifiedVisiblePendingOwnerById.get(run.sessionId) !== run.accountId
            );
            if (!isProtectedPending) {
                entry.row.sessions.push({
                    sessionId: run.sessionId,
                    accountId: run.accountId,
                    username: acc?.username ?? run.accountId.slice(-8),
                    ...(adminNote ? { adminNote } : {}),
                    engine: run.engine || 'unknown',
                    model: null,
                    active: true,
                    thinking: true,
                    shared,
                    dispatchMode: shared ? (entry.row.clusterMode === 'cluster' ? 'cluster' : 'pinned') : 'owner',
                    startedAt: run.createdAt.getTime(),
                    lastActivityAt: run.updatedAt.getTime(),
                    liveMemoryBytes: 0,
                });
            }
            entry.row.concurrency.activeTotal += 1;
            if (shared) entry.row.concurrency.activeShared += 1;
            else entry.row.concurrency.activeOwner += 1;
            entry.row.concurrency.running += 1;
        }

        // Keyset-paginated usage scan for per-machine slot heatmap.
        let reportsTruncated = false;
        let scanned = 0;
        let cursorCreatedAt: Date | null = null;
        let cursorId: string | null = null;
        while (true) {
            const where: Record<string, unknown> = {
                key: { startsWith: 'u2:' },
                sessionId: { not: null },
                createdAt: { gte: startDate, lt: endDate },
            };
            if (cursorCreatedAt && cursorId) {
                where.OR = [
                    { createdAt: { gt: cursorCreatedAt } },
                    { createdAt: cursorCreatedAt, id: { gt: cursorId } },
                ];
            }
            const rows = await db.usageReport.findMany({
                where,
                select: { id: true, createdAt: true, data: true },
                orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
                take: TEAM_USAGE_PAGE_SIZE + 1,
            });
            const hasMore = rows.length > TEAM_USAGE_PAGE_SIZE;
            const page = hasMore ? rows.slice(0, TEAM_USAGE_PAGE_SIZE) : rows;
            for (const row of page) {
                const rec = row.data?.detail;
                if (!rec || !rec.machineId || rec.occurredAt < start || rec.occurredAt >= end) continue;
                const entry = ensureMachineEntry(rec.machineId);
                const tot = usageTotal(rec.tokens);
                entry.row.totals.requests += 1;
                entry.row.totals.tokens += tot;
                if (rec.sessionId) entry.totalSessionIds.add(rec.sessionId);

                const slotIdx = slotIndexFor(rec.occurredAt);
                if (slotIdx >= 0 && slotIdx < entry.row.heatmap.length) {
                    const cell = entry.row.heatmap[slotIdx];
                    cell.requests += 1;
                    cell.tokens += tot;
                    if (rec.sessionId) entry.slotSessions[slotIdx].add(rec.sessionId);
                }
            }
            scanned += page.length;
            if (!hasMore || page.length === 0) break;
            if (scanned >= TEAM_USAGE_MAX_ROWS) {
                reportsTruncated = true;
                break;
            }
            const last = page[page.length - 1];
            if (!last?.createdAt || !last?.id) break;
            cursorCreatedAt = last.createdAt;
            cursorId = last.id;
        }

        const machines: MachineDispatchRow[] = [];
        for (const entry of rowByMachine.values()) {
            entry.row.totals.sessions = Math.max(entry.totalSessionIds.size, entry.row.sessions.length);
            for (let i = 0; i < entry.row.heatmap.length; i++) {
                entry.row.heatmap[i].sessions = entry.slotSessions[i].size;
            }
            entry.row.sessions.sort((a, b) => Number(b.thinking) - Number(a.thinking) || b.lastActivityAt - a.lastActivityAt);
            machines.push(entry.row);
        }

        machines.sort((a, b) =>
            Number(b.online) - Number(a.online)
            || b.concurrency.activeTotal - a.concurrency.activeTotal
            || b.totals.tokens - a.totals.tokens
            || a.machineName.localeCompare(b.machineName));

        const response: MachineDispatchResponse = {
            range: { start, end },
            granularity,
            slotLabels,
            machines,
            pools: dispatchPools.map((p) => ({ id: p.id, name: p.name, isDefault: p.isDefault })),
            generatedAt: now,
            ...(reportsTruncated ? { truncated: true } : {}),
        };
        return response;
    });
}
