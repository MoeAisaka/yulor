import { sourceReader, readableSource } from '../specialists/inheritance';
import { randomBytes, randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { Prisma } from '@/generated/client';
import { isPendingApprovalBlocked, parseBearerAuthorization, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE } from '@/lmc/access/pendingApproval';
import { canUseChildMachine } from '../specialists/leadPolicy';
import { sharedLeadAudience } from '../specialists/leadPolicy';
import { requireLeadRun } from '../specialists/leadWorkers';
import { specialistStore } from '../specialists/store';
import { assertBotScopeNotMutated, assertOrchestrationRoleNotForged } from '@/app/api/socket/sessionUpdateHandler';
import { isRequestClosed } from '@/app/api/bodyLimits';
import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { accessTransaction } from './transaction';
import {
    AccessError,
    buildSharedMachineCliAvailability,
    canExecuteMachine,
    canExecuteMachineEngine,
    resolveAllowedMachineEngines,
    SHARED_MACHINE_ENGINES,
    type SharedMachineCliAvailability,
    type SharedMachineEngine,
} from './policy';
import { sharedActionTarget, sharedMachineTarget } from './execution';
import { decryptResourceJson, encryptResourceJson } from './resourceCrypto';
import { sessionResponse, readableSession } from './sessions';
import { multiAccountEnabled } from './features';
import { SharedRuntimeSchema, type AccountQuotaSnapshot } from 'lmc-wire';
import { requireSessionAction } from './execution';
import { notifyAccountAccessChanged, notifySessionAccessChanged, notifySharedSession } from './sessionNotifications';
import { sharingChanges } from './resources';
import { allocateUserSeq } from '@/storage/seq';
import { buildUpdateSessionUpdate, eventRouter } from '@/app/events/eventRouter';
import { randomKeyNaked } from '@/utils/randomKeyNaked';
import {
    assertModelSelectionAllowed,
    isStoredSessionWorker,
    memberPolicyStore,
    resolveEffectiveMemberPolicy,
    type PolicySessionRole,
} from './memberPolicies';
import {
    resolveSharedRuntimeLaunchModes,
    SHARED_PERMISSION_MODE_SET,
    SHARED_PERMISSION_MODES,
} from './launchModes';
export { resolveSharedRuntimeLaunchModes };
import { clusterStore, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import { collectRegisteredAgentHostTargets, isTrustedAttestingMachine, normalizeBlockedTargetToken } from './forbiddenAgentHosts';
import { advanceClusterLease, readVaultMeta } from './clusterSessionSync';
import { parseClusterEgress, parseClusterPools, rebalanceClusterRun } from './clusterRuntime';
import { isMachineInAccountPool, resolveAccountClusterPoolAccess, type AccountClusterPoolAccess } from './clusterPools';
import { prismaDepartmentStore } from './dingtalk/departments';
import {
    clusterBreakers,
    engineBreakerKey,
    machineBreakerKey,
    sanitizeHardwareHeadroom,
    summarizeHardwareHeadroom,
    type AdminHardwareHeadroom,
    type SanitizedHardwareHeadroom,
} from './clusterScheduler';
import { marketplaceStore } from '../marketplace/store';
import { loadAccountAudienceContext } from '../marketplace/audienceContext';
import { isSessionCurrentlyThinking } from './userTelemetry';
import { getCachedTeamQuotaByMachine } from '@/app/api/quotaHistory';
import { trafficEgressStore } from './trafficEgress';
import type { AccountRole } from './policy';
import { transferProvenanceStore } from './transferProvenance';
import { botScopeFromSessionMetadata, confidentialScopeFromSessionMetadata, isConfidentialSessionTag, parseRuntimeScope, quickAskScopeFromSessionMetadata, shouldSyncPortableSshForRun, shouldSyncPortableSshForSessionMetadata, type SharedRunBotContext, type SharedRunConfidentialContext, type SharedRunQuickAskContext } from './runtimeScope';
import { createConfidentialSessionTag } from './confidentialSession';
export type { SharedRunBotContext } from './runtimeScope';
import {
    buildLocalConnectAppsManifest,
    buildPairingUri,
    buildShortBootstrapCommands,
    connectClaimRateLimiter,
    createLocalConnectAppStream,
    createLocalWinNodeZipStream,
    createLocalWinOpenSshMsiStream,
    renderLanSshBootstrapScript,
    resolveLanAssetOrigin,
    resolveLocalConnectApp,
    resolveLocalWinNodeZip,
    resolveLocalWinOpenSshMsi,
    SETUP_TICKET_TOKEN_RE,
    sshSetupTicketStore,
    STRICT_SSH_PUBLIC_KEY_RE,
} from './sshBootstrap';
import {
    getRevokedResumeDrainHandler,
    getSwitchEngineTargetResolver,
    getSwitchHandoffBriefingCompiler,
    hasPendingDrainMatch,
    isActiveGraceDrain,
} from './sessionDrainGrace';
import {
    isPortableSshHostRole,
    MachineDeviceRoleSchema,
    machineRoleStore,
    resolveEffectiveMachineRole,
    type MachineDeviceRole,
} from './machineRoles';
import {
    portableSshStore,
    type PortableSshProfile,
} from './portableSsh';
import {
    MAX_SSH_RELAY_BODY_BYTES,
    MAX_SSH_RELAY_FILE_BYTES,
    sshFileRelayStore,
    type SshRelayUploadReservation,
} from './sshFileRelay';
import { getAccountLiveSessionMemoryMap } from './userTelemetry';

export interface SharedMachineResources {
    sampledAt: number;
    memory: { totalBytes: number; availableBytes: number };
    sessions: Record<string, { rssBytes: number; processes: number }>;
}

/**
 * Extracts host memory and actor-owned session RSS from a machine's decrypted daemonState.
 * Strictly strips all other accounts' session IDs/RSS and host daemonRssBytes.
 */
export function filterSharedMachineResources(
    rawDaemonState: unknown,
    actorSessionIds: ReadonlySet<string>,
    liveActorMemory?: Readonly<Record<string, { rssBytes: number; processes: number }>>,
): SharedMachineResources | undefined {
    if (!rawDaemonState || typeof rawDaemonState !== 'object' || Array.isArray(rawDaemonState)) {
        return undefined;
    }
    const rawResources = (rawDaemonState as Record<string, unknown>).resources;
    if (!rawResources || typeof rawResources !== 'object' || Array.isArray(rawResources)) {
        return undefined;
    }
    const rec = rawResources as Record<string, unknown>;
    const sampledAt = typeof rec.sampledAt === 'number' && Number.isFinite(rec.sampledAt) ? rec.sampledAt : 0;
    const rawMem = rec.memory && typeof rec.memory === 'object' && !Array.isArray(rec.memory)
        ? rec.memory as Record<string, unknown>
        : null;
    const totalBytes = typeof rawMem?.totalBytes === 'number' && Number.isFinite(rawMem.totalBytes) ? rawMem.totalBytes : 0;
    const availableBytes = typeof rawMem?.availableBytes === 'number' && Number.isFinite(rawMem.availableBytes) ? rawMem.availableBytes : -1;
    if (totalBytes <= 0 || availableBytes < 0) {
        return undefined;
    }

    const sessions: Record<string, { rssBytes: number; processes: number }> = {};
    const rawSessions = rec.sessions && typeof rec.sessions === 'object' && !Array.isArray(rec.sessions)
        ? rec.sessions as Record<string, unknown>
        : null;
    if (rawSessions) {
        for (const sid of actorSessionIds) {
            const entry = rawSessions[sid];
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
            const e = entry as Record<string, unknown>;
            if (typeof e.rssBytes === 'number' && Number.isFinite(e.rssBytes) && e.rssBytes > 0) {
                const processes = typeof e.processes === 'number' && Number.isFinite(e.processes) && e.processes >= 0
                    ? Math.round(e.processes)
                    : 1;
                sessions[sid] = { rssBytes: Math.round(e.rssBytes), processes };
            }
        }
    }
    if (liveActorMemory) {
        for (const sid of actorSessionIds) {
            if (sessions[sid]) continue;
            const live = liveActorMemory[sid];
            if (live && Number.isFinite(live.rssBytes) && live.rssBytes > 0) {
                sessions[sid] = { rssBytes: Math.round(live.rssBytes), processes: Math.max(1, Math.round(live.processes || 1)) };
            }
        }
    }

    return {
        sampledAt: sampledAt || Date.now(),
        memory: { totalBytes, availableBytes },
        sessions,
    };
}

export type SharedMachineEgressStatus = 'ok' | 'degraded' | 'unreachable' | 'region_restricted' | 'unknown';
export type SharedMachineConcurrencyLimits = { accountLimit: number; machineTotalLimit?: number };
export type MemberQuotaHeadroom = Pick<SharedMachineEngineQuotaHeadroom, 'status'>;
export type MemberHardwareHeadroom = Pick<SanitizedHardwareHeadroom, 'status'>;

/** One row of `GET /v1/lmc/shared-machines`. */
export interface SharedMachineListEntry {
    id: string;
    name: string;
    host?: string;
    displayName?: string;
    platform: string;
    deviceRole: MachineDeviceRole;
    active: boolean;
    lastActiveAt: number;
    canExecute: boolean;
    allowedEngines: SharedMachineEngine[];
    agentVersion?: string;
    cliAvailability?: SharedMachineCliAvailability;
    modelCatalogs?: unknown;
    concurrencyLimits?: SharedMachineConcurrencyLimits;
    currentAccountActive?: number;
    resources?: SharedMachineResources;
    egressStatus?: Partial<Record<SharedMachineEngine, SharedMachineEgressStatus>>;
    quotaHeadroom?: Partial<Record<SharedMachineEngine, SharedMachineEngineQuotaHeadroom | MemberQuotaHeadroom>>;
    hardwareHeadroom?: SanitizedHardwareHeadroom | MemberHardwareHeadroom;
    clusterMode?: 'pinned' | 'cluster';
    accessSource?: 'grant' | 'cluster' | 'both';
}

export const MEMBER_CLOUD_NODE_LABEL_PREFIX = '云端节点 ';

/** Strips exact remaining percentages, keeping only the discrete per-engine status. */
export function buildMemberQuotaHeadroom(
    quotaHeadroom: SharedMachineListEntry['quotaHeadroom'],
): Partial<Record<SharedMachineEngine, MemberQuotaHeadroom>> | undefined {
    if (!quotaHeadroom) return undefined;
    const out: Partial<Record<SharedMachineEngine, MemberQuotaHeadroom>> = {};
    for (const eng of SHARED_MACHINE_ENGINES) {
        const entry = quotaHeadroom[eng];
        if (entry) out[eng] = { status: entry.status };
    }
    return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Member view of one shared machine (always owned by someone else): an opaque label, no host,
 * platform, agent version, raw resources, egress detail or machine-wide limit. Engines whose
 * egress is unreachable / region_restricted are folded into `cliAvailability[eng] = false`
 * so routing still avoids them without exposing why.
 */
export function sanitizeSharedMachineForMember(entry: SharedMachineListEntry, label: string): SharedMachineListEntry {
    let cliAvailability = entry.cliAvailability;
    if (cliAvailability && entry.egressStatus) {
        const folded: SharedMachineCliAvailability = { ...cliAvailability };
        for (const eng of SHARED_MACHINE_ENGINES) {
            const st = entry.egressStatus[eng];
            if (st === 'unreachable' || st === 'region_restricted') folded[eng] = false;
        }
        cliAvailability = folded;
    }
    const quotaHeadroom = buildMemberQuotaHeadroom(entry.quotaHeadroom);
    return {
        id: entry.id,
        name: label,
        displayName: label,
        platform: '',
        deviceRole: entry.deviceRole,
        active: entry.active,
        lastActiveAt: entry.lastActiveAt,
        canExecute: entry.canExecute,
        allowedEngines: entry.allowedEngines,
        ...(cliAvailability !== undefined ? { cliAvailability } : {}),
        ...(entry.modelCatalogs !== undefined ? { modelCatalogs: entry.modelCatalogs } : {}),
        ...(entry.concurrencyLimits ? { concurrencyLimits: { accountLimit: entry.concurrencyLimits.accountLimit } } : {}),
        ...(typeof entry.currentAccountActive === 'number' ? { currentAccountActive: entry.currentAccountActive } : {}),
        ...(quotaHeadroom ? { quotaHeadroom } : {}),
        ...(entry.hardwareHeadroom ? { hardwareHeadroom: { status: entry.hardwareHeadroom.status } } : {}),
        ...(entry.clusterMode ? { clusterMode: entry.clusterMode } : {}),
        ...(entry.accessSource ? { accessSource: entry.accessSource } : {}),
    };
}

/**
 * Filters candidate readable shared machine rows with the exact same eligibility rules
 * used by GET /v1/lmc/shared-machines so opaque `云端节点 N` labels never drift when a
 * machine is deleted, loses its encryption key, or changes owner.
 */
export function filterListableSharedMachineIds(params: {
    grantOwnerByMachineId: ReadonlyMap<string, string>;
    clusterReadableIds: ReadonlySet<string>;
    machines: ReadonlyArray<{ id: string; accountId: string; dataEncryptionKey: unknown }>;
}): string[] {
    const listable: string[] = [];
    for (const machine of params.machines) {
        if (!machine.dataEncryptionKey) continue;
        if (params.clusterReadableIds.has(machine.id)) {
            listable.push(machine.id);
            continue;
        }
        const grantOwner = params.grantOwnerByMachineId.get(machine.id);
        if (grantOwner !== undefined && machine.accountId === grantOwner) {
            listable.push(machine.id);
        }
    }
    return listable;
}

/** Labels are 1-based and assigned by ascending machine id, so they stay stable across reorders. */
export function buildMemberCloudNodeLabelMap(machineIds: readonly string[]): Map<string, string> {
    const sorted = Array.from(new Set(machineIds)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return new Map(sorted.map((id, idx) => [id, `${MEMBER_CLOUD_NODE_LABEL_PREFIX}${idx + 1}`] as const));
}

export function sanitizeSharedMachineListForMember(entries: readonly SharedMachineListEntry[]): SharedMachineListEntry[] {
    const labelMap = buildMemberCloudNodeLabelMap(entries.map((e) => e.id));
    return entries.map((e) => sanitizeSharedMachineForMember(e, labelMap.get(e.id) ?? `${MEMBER_CLOUD_NODE_LABEL_PREFIX}1`));
}

/** Members learn only whether a cluster node exists / is online (0 or 1), never the fleet size. */
export function maskMemberClusterNodeCounts<T extends { allowedEngines: readonly unknown[]; onlineNodeCount: number; totalNodeCount: number }>(cluster: T): T {
    const hasEngines = cluster.allowedEngines.length > 0;
    return {
        ...cluster,
        onlineNodeCount: hasEngines && cluster.onlineNodeCount > 0 ? 1 : 0,
        totalNodeCount: hasEngines && cluster.totalNodeCount > 0 ? 1 : 0,
    };
}

const idSchema = z.object({ id: z.string().regex(/^[\w-]{1,191}$/) });
const sharedPermissionModeSchema = z.enum(SHARED_PERMISSION_MODES);
export type SharedMachineEngineQuotaHeadroom = {
    fiveHourRemainingPct?: number;
    sevenDayRemainingPct?: number;
    status: 'ok' | 'low' | 'exhausted' | 'unknown';
};

/**
 * Computes a strictly sanitized per-engine quota headroom map for shared-machine callers.
 * Scoped strictly to `allowedEngines` with rounded integer percentages and discrete status;
 * never exposes emails, account identifiers, pool IDs, credits, or Poe/billing details.
 */
export function buildSharedMachineQuotaHeadroom(input: {
    daemonState: unknown;
    metadata: unknown;
    liveQuotaSnapshot: AccountQuotaSnapshot | null;
    allowedEngines: readonly SharedMachineEngine[];
}): Partial<Record<SharedMachineEngine, SharedMachineEngineQuotaHeadroom>> {
    const pools = parseClusterPools(input.daemonState, input.metadata, input.liveQuotaSnapshot);
    const liveProviders = Array.isArray(input.liveQuotaSnapshot?.providers) ? input.liveQuotaSnapshot!.providers : [];
    const out: Partial<Record<SharedMachineEngine, SharedMachineEngineQuotaHeadroom>> = {};
    for (const eng of input.allowedEngines) {
        const pool = pools[eng];
        const five = typeof pool?.fiveHourRemainingPct === 'number' && Number.isFinite(pool.fiveHourRemainingPct)
            ? Math.max(0, Math.min(100, Math.round(pool.fiveHourRemainingPct)))
            : undefined;
        const seven = typeof pool?.sevenDayRemainingPct === 'number' && Number.isFinite(pool.sevenDayRemainingPct)
            ? Math.max(0, Math.min(100, Math.round(pool.sevenDayRemainingPct)))
            : undefined;
        if (five !== undefined || seven !== undefined) {
            const minPct = five !== undefined && seven !== undefined ? Math.min(five, seven) : (five ?? seven)!;
            const status: SharedMachineEngineQuotaHeadroom['status'] =
                minPct <= 5 ? 'exhausted' : minPct <= 20 ? 'low' : 'ok';
            out[eng] = {
                ...(five !== undefined ? { fiveHourRemainingPct: five } : {}),
                ...(seven !== undefined ? { sevenDayRemainingPct: seven } : {}),
                status,
            };
            continue;
        }
        // Fallback for credit-based providers (e.g. Codex usageCredits without 5h/7d windows):
        // emit only a discrete headroom tier and never expose exact credit/billing balances.
        const provider = liveProviders.find((p) => p?.engine === eng);
        const credits = provider?.usageCredits;
        if (credits && (credits.unlimited === true || typeof credits.balance === 'number')) {
            const status: SharedMachineEngineQuotaHeadroom['status'] =
                credits.unlimited === true || (typeof credits.balance === 'number' && credits.balance > 20)
                    ? 'ok'
                    : (typeof credits.balance === 'number' && credits.balance > 0 ? 'low' : 'exhausted');
            out[eng] = { status };
        }
    }
    return out;
}

export async function requireMachineExecution(
    tx: Prisma.TransactionClient,
    actorId: string,
    machineId: string,
    engine?: string,
    opts?: { allowDefaultOverflow?: boolean },
) {
    if (!multiAccountEnabled()) throw new AccessError(404, 'not_enabled', '多账号功能尚未启用');
    const [actor, machine, policy] = await Promise.all([
        tx.account.findUnique({ where: { id: actorId }, select: { enabled: true, role: true } }),
        tx.machine.findUnique({ where: { id: machineId } }),
        tx.lmcResourcePolicy.findUnique({ where: { kind_resourceId: { kind: 'machine', resourceId: machineId } }, include: { grants: { where: { accountId: actorId } } } }),
    ]);
    const rawActions = Array.isArray(policy?.grants[0]?.actions) ? (policy.grants[0].actions as string[]) : [];
    const isOwner = Boolean(machine && machine.accountId === actorId);
    const hasExplicitGrant = Boolean(
        machine
        && policy?.ownerAccountId === machine.accountId
        && rawActions.includes('read')
        && canExecuteMachine(rawActions),
    );
    if (actor?.enabled && machine && !isOwner && !hasExplicitGrant) {
        // v2.9.0 cluster fallback: admin-owned `cluster` machines serve cluster-enabled members.
        const clusterEngines = await resolveClusterMachineEngines(
            tx,
            { id: actorId, enabled: actor.enabled, role: actor.role },
            machine,
            { allowDefaultOverflow: opts?.allowDefaultOverflow === true },
        );
        if (clusterEngines) {
            if (engine && !clusterEngines.includes(engine as SharedMachineEngine)) {
                throw new AccessError(403, 'engine_forbidden', '你没有在动态算力集群上使用该 CLI 引擎的权限');
            }
            if (!machine.dataEncryptionKey) throw new AccessError(409, 'legacy_machine', '设备密钥版本不支持共享，请升级并重新连接');
            return { machine, version: policy?.version ?? 0, allowedEngines: clusterEngines, accessSource: 'cluster' as const };
        }
    }
    if (!actor?.enabled || !machine || (!isOwner && !hasExplicitGrant)) {
        throw new AccessError(403, 'device_forbidden', '设备使用权限已撤销或尚未授予');
    }
    const allowedEngines: SharedMachineEngine[] = isOwner
        ? [...SHARED_MACHINE_ENGINES]
        : resolveAllowedMachineEngines(rawActions);
    if (engine && !isOwner && !canExecuteMachineEngine(rawActions, engine)) {
        throw new AccessError(403, 'engine_forbidden', '你没有在此设备上使用该 CLI 引擎的权限');
    }
    if (!machine.dataEncryptionKey) throw new AccessError(409, 'legacy_machine', '设备密钥版本不支持共享，请升级并重新连接');
    return { machine, version: policy?.version ?? 0, allowedEngines, accessSource: (isOwner ? 'owner' : 'grant') as 'owner' | 'grant' | 'cluster' };
}

/**
 * Returns the engines an actor may run on `machine` through dynamic compute-cluster access,
 * or null when cluster access does not apply (fail-closed). Requirements: machine mode is
 * `cluster`, has a data key, is owned by an enabled admin other than the actor, and the actor
 * is an enabled admin or has `clusterAccess.enabled`.
 */
export async function resolveClusterMachineEngines(
    tx: Prisma.TransactionClient,
    actor: { id: string; enabled: boolean; role: string },
    machine: { id: string; accountId: string; dataEncryptionKey: unknown },
    /** Pre-resolved pool scope (lists) or single poolId (legacy callers); resolved here otherwise. */
    opts: { poolId?: string | null; poolAccess?: AccountClusterPoolAccess | null; allowDefaultOverflow?: boolean } = {},
): Promise<SharedMachineEngine[] | null> {
    if (!actor.enabled) return null;
    if (machine.accountId === actor.id || machine.dataEncryptionKey == null) return null;
    if (clusterStore.getMachineMode(machine.id) !== 'cluster') return null;
    const owner = await tx.account.findUnique({ where: { id: machine.accountId }, select: { enabled: true, role: true } });
    if (!owner || owner.role !== 'admin' || owner.enabled !== true) return null;
    if (actor.role === 'admin') return [...SHARED_MACHINE_ENGINES];
    if (memberPolicyStore.isApprovalPending(actor.id)) return null;
    const access = resolveEffectiveMemberPolicy(actor.id, actor.role as AccountRole).clusterAccess;
    if (!access.enabled || access.engines.length === 0) return null;
    // v2.10.50: strict pool isolation by default; v2.10.80: supports admin-granted extraPoolIds.
    // v2.10.72: emergency overflow to `default` is ONLY granted when explicitly flagged.
    const poolScope = opts.poolAccess !== undefined
        ? opts.poolAccess
        : opts.poolId !== undefined
            ? opts.poolId
            : await resolveAccountClusterPoolAccess(actor.id, actor.role, prismaDepartmentStore(tx));
    if (!isMachineInAccountPool(machine.id, poolScope, { allowFallback: opts.allowDefaultOverflow === true })) return null;
    return SHARED_MACHINE_ENGINES.filter((eng) => access.engines.includes(eng));
}

export type AuthorizeDeviceRunOptions = {
    expectedMachineId?: string;
    allowGraceDrain?: boolean;
};

export async function authorizeDeviceRun(
    tx: Prisma.TransactionClient,
    sessionId: string,
    opts?: AuthorizeDeviceRunOptions,
) {
    const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId } });
    if (!run) return;
    if (opts?.expectedMachineId && run.machineId !== opts.expectedMachineId) {
        throw new AccessError(403, 'device_changed', '会话已迁移至其他设备');
    }
    // requireMachineExecution validates live account status, machine read+execute
    // grants, and exact engine permission on every call, so an unrelated machine
    // policy version bump (e.g. granting another member) must not brick existing
    // authorized member sessions.
    let access;
    const existingDefaultOverflow = clusterStore.getMachineMode(run.machineId) === 'cluster'
        && clusterStore.getMachinePoolId(run.machineId) === DEFAULT_CLUSTER_POOL_ID;
    try {
        access = await requireMachineExecution(tx, run.accountId, run.machineId, run.engine, {
            allowDefaultOverflow: existingDefaultOverflow,
        });
    } catch (error) {
        if (
            error instanceof AccessError
            && error.status === 403
            && (error.code === 'device_forbidden' || error.code === 'engine_forbidden')
        ) {
            const match = { accountId: run.accountId, machineId: run.machineId, engine: run.engine };
            if (hasPendingDrainMatch(sessionId, match)) {
                // Fail-closed re-check: disabled/pending accounts or changed host ownership
                // immediately terminate even an in-flight grace turn or draining state.
                const [account, machine] = await Promise.all([
                    tx.account.findUnique({ where: { id: run.accountId }, select: { enabled: true, role: true } }),
                    tx.machine.findUnique({ where: { id: run.machineId }, select: { accountId: true } }),
                ]);
                const stillEligibleForDrain = Boolean(
                    account?.enabled
                    && (account.role === 'admin' || !memberPolicyStore.isApprovalPending(run.accountId))
                    && machine?.accountId === run.hostOwnerId,
                );
                if (stillEligibleForDrain) {
                    if (opts?.allowGraceDrain && isActiveGraceDrain(sessionId, match)) {
                        return;
                    }
                    throw new AccessError(409, 'session_draining', '会话正在完成当前回合，完成后将自动切换至其他已授权设备，请稍候重试');
                }
            }
        }
        throw error;
    }
    if (access.machine.accountId !== run.hostOwnerId) {
        throw new AccessError(403, 'device_changed', '设备共享范围已变化，请重新打开此会话');
    }
}

const CONCURRENCY_LIMIT_TAG_RE = /^\[CONCURRENCY_LIMIT:(account|owner|machine):(\d+)\/(\d+)\]\s*([\s\S]+)$/;

export type ExtractedConcurrencyLimit = {
    message: string;
    scope?: 'account' | 'owner' | 'machine';
    current?: number;
    limit?: number;
};

export function extractConcurrencyLimitError(raw: unknown): ExtractedConcurrencyLimit | null {
    if (typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const tagged = trimmed.match(CONCURRENCY_LIMIT_TAG_RE);
    if (tagged) {
        return {
            scope: tagged[1] as 'account' | 'owner' | 'machine',
            current: Number(tagged[2]),
            limit: Number(tagged[3]),
            message: tagged[4].trim().slice(0, 300),
        };
    }
    if (
        trimmed.includes('已达并发上限')
        || trimmed.includes('同时运行的共享会话已达上限')
        || trimmed.includes('共享会话总数已达上限')
    ) {
        return { message: trimmed.slice(0, 300) };
    }
    return null;
}

/**
 * Patch encrypted session metadata during a shared-device refresh and push the
 * live update over WebSocket so members see the exact same 4-step progress card
 * (`queued` -> `preflight` -> `refreshing` -> `verifying` -> `applied`/`error`)
 * as direct host owners, without briefly flipping into Archived.
 */
export async function patchSharedSessionRefreshMetadata(
    sessionId: string,
    accountId: string,
    patch: Record<string, unknown>,
): Promise<void> {
    for (let attempt = 0; attempt < 3; attempt++) {
        const updated = await db.$transaction(async tx => {
            const current = await tx.session.findUnique({
                where: { id: sessionId },
                select: { id: true, accountId: true, metadata: true, metadataVersion: true, dataEncryptionKey: true },
            });
            if (!current || current.accountId !== accountId || !current.dataEncryptionKey) {
                return null;
            }
            return lmcAuth.withResourceKey(
                tx,
                { accountId, ownerKey: current.dataEncryptionKey, keyMode: 'sealed' },
                async key => {
                    const decrypted = decryptResourceJson(key, current.metadata);
                    const nextMeta: Record<string, unknown> = decrypted && typeof decrypted === 'object' && !Array.isArray(decrypted)
                        ? { ...(decrypted as Record<string, unknown>) }
                        : {};
                    for (const [k, v] of Object.entries(patch)) {
                        if (v === undefined) delete nextMeta[k];
                        else nextMeta[k] = v;
                    }
                    const encryptedMeta = encryptResourceJson(key, nextMeta);
                    const nextVersion = current.metadataVersion + 1;
                    const cas = await tx.session.updateMany({
                        where: { id: sessionId, metadataVersion: current.metadataVersion },
                        data: { metadata: encryptedMeta, metadataVersion: nextVersion },
                    });
                    if (cas.count === 0) return 'conflict' as const;
                    return { encryptedMeta, nextVersion };
                },
            );
        });
        if (updated === 'conflict') continue;
        if (!updated) return;
        const updSeq = await allocateUserSeq(accountId);
        eventRouter.emitUpdate({
            userId: accountId,
            payload: buildUpdateSessionUpdate(
                sessionId,
                updSeq,
                randomKeyNaked(12),
                { value: updated.encryptedMeta, version: updated.nextVersion },
            ),
            recipientFilter: { type: 'all-interested-in-session', sessionId },
        });
        void notifySharedSession(accountId, sessionId);
        return;
    }
}

const SWITCH_ENGINE_LABELS: Record<'claude' | 'codex' | 'agy', string> = {
    claude: 'Claude Code',
    codex: 'Codex',
    agy: 'Antigravity',
};

const SWITCH_NATIVE_ID_KEY: Record<'claude' | 'codex' | 'agy', 'claudeSessionId' | 'codexThreadId' | 'agyConversationId'> = {
    claude: 'claudeSessionId',
    codex: 'codexThreadId',
    agy: 'agyConversationId',
};

export type SharedSwitchMetadataInput = {
    fromEngine: 'claude' | 'codex' | 'agy';
    toEngine: 'claude' | 'codex' | 'agy';
    modelMode?: string | null;
    permissionMode?: string | null;
    fallbackBriefing?: string | null;
    relocation?: {
        targetMachineId: string;
        targetHostName: string;
        targetClusterManaged: boolean;
        leaseEpoch?: number;
    } | null;
    now: number;
};

/**
 * Strips revoked or worker-only model/effort/fastMode overrides from stored session metadata
 * (including `sharedLaunch`) before resuming or draining an interactive session, so a live admin
 * policy tightening never causes a stale session to boot into a 403 loop.
 */
export function sanitizeSessionPolicyFieldsForRole(input: {
    currentMeta: Record<string, unknown>;
    accountId: string;
    actorRole: AccountRole;
    engine: string;
    sessionRole: PolicySessionRole;
}): { changed: boolean; nextMeta: Record<string, unknown>; patch: Record<string, unknown> } {
    const { currentMeta, accountId, actorRole, engine, sessionRole } = input;
    if (actorRole === 'admin') {
        return { changed: false, nextMeta: currentMeta, patch: {} };
    }
    const policy = resolveEffectiveMemberPolicy(accountId, actorRole);
    const nextMeta: Record<string, unknown> = { ...currentMeta };
    const patch: Record<string, unknown> = {};
    let changed = false;

    const isFieldAllowed = (opts: { modelMode?: string | null; effortLevel?: string | null; fastMode?: boolean | null }): boolean => {
        try {
            assertModelSelectionAllowed({
                role: actorRole,
                policy,
                engine,
                modelMode: opts.modelMode ?? null,
                effortLevel: opts.effortLevel ?? null,
                fastMode: opts.fastMode ?? null,
                sessionRole,
                requireConcreteModelOnWorkerOnly: sessionRole === 'interactive' && Boolean(opts.modelMode),
            });
            return true;
        } catch (err) {
            if (err instanceof AccessError) return false;
            throw err;
        }
    };

    const rawModel = typeof currentMeta.modelMode === 'string' && currentMeta.modelMode.trim()
        ? currentMeta.modelMode.trim()
        : null;
    if (rawModel && !isFieldAllowed({ modelMode: rawModel })) {
        delete nextMeta.modelMode;
        patch.modelMode = undefined;
        changed = true;
    }

    const effectiveModelForEffort = typeof nextMeta.modelMode === 'string' && nextMeta.modelMode.trim()
        ? nextMeta.modelMode.trim()
        : null;
    const rawEffort = typeof currentMeta.effortLevel === 'string' && currentMeta.effortLevel.trim()
        ? currentMeta.effortLevel.trim()
        : null;
    if (rawEffort && !isFieldAllowed({ modelMode: effectiveModelForEffort, effortLevel: rawEffort })) {
        delete nextMeta.effortLevel;
        patch.effortLevel = undefined;
        changed = true;
    }

    if (currentMeta.fastMode === true && !isFieldAllowed({ fastMode: true })) {
        nextMeta.fastMode = false;
        patch.fastMode = false;
        changed = true;
    }

    const rawLaunch = currentMeta.sharedLaunch && typeof currentMeta.sharedLaunch === 'object' && !Array.isArray(currentMeta.sharedLaunch)
        ? { ...(currentMeta.sharedLaunch as Record<string, unknown>) }
        : null;
    if (rawLaunch) {
        let launchChanged = false;
        const launchModel = typeof rawLaunch.modelMode === 'string' && rawLaunch.modelMode.trim()
            ? rawLaunch.modelMode.trim()
            : null;
        if (launchModel && !isFieldAllowed({ modelMode: launchModel })) {
            delete rawLaunch.modelMode;
            launchChanged = true;
        }
        const effectiveLaunchModel = typeof rawLaunch.modelMode === 'string' && rawLaunch.modelMode.trim()
            ? rawLaunch.modelMode.trim()
            : null;
        const launchEffort = typeof rawLaunch.effortLevel === 'string' && rawLaunch.effortLevel.trim()
            ? rawLaunch.effortLevel.trim()
            : null;
        if (launchEffort && !isFieldAllowed({ modelMode: effectiveLaunchModel, effortLevel: launchEffort })) {
            delete rawLaunch.effortLevel;
            launchChanged = true;
        }
        if (rawLaunch.fastMode === true && !isFieldAllowed({ fastMode: true })) {
            rawLaunch.fastMode = false;
            launchChanged = true;
        }
        if (launchChanged) {
            nextMeta.sharedLaunch = rawLaunch;
            patch.sharedLaunch = rawLaunch;
            changed = true;
        }
    }

    return { changed, nextMeta, patch };
}

export function sanitizeInteractiveSessionPolicyFields(
    currentMeta: Record<string, unknown>,
    accountId: string,
    actorRole: AccountRole,
    engine: string,
): { changed: boolean; nextMeta: Record<string, unknown>; patch: Record<string, unknown> } {
    if (isStoredSessionWorker(currentMeta)) {
        return { changed: false, nextMeta: currentMeta, patch: {} };
    }
    return sanitizeSessionPolicyFieldsForRole({
        currentMeta,
        accountId,
        actorRole,
        engine,
        sessionRole: 'interactive',
    });
}

/**
 * Pure metadata transition for server-mediated shared-device engine switching.
 * Preserves `flavor` as `fromEngine` so the arriving runner's `refreshSessionRuntimeMetadata`
 * detects `switched = true`, clears only the target engine's stale native thread ID, arms
 * `pendingHandoff`, appends `engineThreadHistory`, and returns a `rollbackPatch` that restores
 * all touched fields if dispatch fails.
 */
export function buildSharedSwitchMetadataPatch(
    currentMeta: Record<string, unknown>,
    input: SharedSwitchMetadataInput,
): { nextMeta: Record<string, unknown>; rollbackPatch: Record<string, unknown> } {
    const nextMeta: Record<string, unknown> = { ...currentMeta };
    const fromLabel = SWITCH_ENGINE_LABELS[input.fromEngine];
    const fromNativeKey = SWITCH_NATIVE_ID_KEY[input.fromEngine];
    const toNativeKey = SWITCH_NATIVE_ID_KEY[input.toEngine];
    const rawPriorId = currentMeta[fromNativeKey];
    const priorId = typeof rawPriorId === 'string' && rawPriorId.trim() ? rawPriorId.trim() : null;

    const existingHistory = Array.isArray(currentMeta.engineThreadHistory)
        ? currentMeta.engineThreadHistory.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object' && !Array.isArray(item)))
        : [];
    const nextHistory = [...existingHistory];
    if (priorId && !nextHistory.some((entry) => entry.id === priorId)) {
        nextHistory.push({
            engine: fromLabel,
            flavor: input.fromEngine,
            id: priorId,
            endedAt: input.now,
        });
    }
    const cappedHistory = nextHistory.slice(-24);

    const trimmedBriefing = typeof input.fallbackBriefing === 'string'
        ? input.fallbackBriefing.trim().slice(0, 32_000)
        : '';
    const defaultBriefing = [
        `[handoff from ${fromLabel}]`,
        'This session was switched from the previous engine. Call read_session_transcript to inspect the full conversation history before continuing.',
    ].join('\n\n');
    const briefing = trimmedBriefing || defaultBriefing;

    const safePermissionMode = typeof input.permissionMode === 'string' && SHARED_PERMISSION_MODE_SET.has(input.permissionMode.trim())
        ? input.permissionMode.trim()
        : undefined;
    const normalizedModel = typeof input.modelMode === 'string' && input.modelMode.trim()
        ? input.modelMode.trim()
        : null;

    const prevLaunch = currentMeta.sharedLaunch && typeof currentMeta.sharedLaunch === 'object' && !Array.isArray(currentMeta.sharedLaunch)
        ? { ...(currentMeta.sharedLaunch as Record<string, unknown>) }
        : {};
    const nextLaunch: Record<string, unknown> = {
        ...prevLaunch,
        modelMode: normalizedModel,
        effortLevel: null,
        ...(safePermissionMode ? { permissionMode: safePermissionMode } : {}),
    };

    const rollbackPatch: Record<string, unknown> = {
        modelMode: Object.prototype.hasOwnProperty.call(currentMeta, 'modelMode') ? currentMeta.modelMode : undefined,
        effortLevel: Object.prototype.hasOwnProperty.call(currentMeta, 'effortLevel') ? currentMeta.effortLevel : undefined,
        permissionMode: Object.prototype.hasOwnProperty.call(currentMeta, 'permissionMode') ? currentMeta.permissionMode : undefined,
        sharedLaunch: Object.prototype.hasOwnProperty.call(currentMeta, 'sharedLaunch') ? currentMeta.sharedLaunch : undefined,
        engineThreadHistory: Object.prototype.hasOwnProperty.call(currentMeta, 'engineThreadHistory') ? currentMeta.engineThreadHistory : undefined,
        [toNativeKey]: Object.prototype.hasOwnProperty.call(currentMeta, toNativeKey) ? currentMeta[toNativeKey] : undefined,
        pendingHandoff: undefined,
    };

    nextMeta.engineThreadHistory = cappedHistory;
    nextMeta.pendingHandoff = {
        from: fromLabel,
        fromFlavor: input.fromEngine,
        source: 'compiled',
        briefing,
        ...(priorId ? { priorThread: { engine: fromLabel, id: priorId } } : {}),
    };
    delete nextMeta[toNativeKey];
    nextMeta.modelMode = normalizedModel;
    nextMeta.effortLevel = null;
    if (safePermissionMode) nextMeta.permissionMode = safePermissionMode;
    nextMeta.sharedLaunch = nextLaunch;
    if (input.relocation) {
        rollbackPatch.machineId = Object.prototype.hasOwnProperty.call(currentMeta, 'machineId') ? currentMeta.machineId : undefined;
        rollbackPatch.host = Object.prototype.hasOwnProperty.call(currentMeta, 'host') ? currentMeta.host : undefined;
        rollbackPatch.clusterManaged = Object.prototype.hasOwnProperty.call(currentMeta, 'clusterManaged') ? currentMeta.clusterManaged : undefined;
        rollbackPatch.clusterLeaseEpoch = Object.prototype.hasOwnProperty.call(currentMeta, 'clusterLeaseEpoch') ? currentMeta.clusterLeaseEpoch : undefined;
        rollbackPatch.clusterRebalancedFrom = Object.prototype.hasOwnProperty.call(currentMeta, 'clusterRebalancedFrom') ? currentMeta.clusterRebalancedFrom : undefined;
        rollbackPatch.clusterRebalancedAt = Object.prototype.hasOwnProperty.call(currentMeta, 'clusterRebalancedAt') ? currentMeta.clusterRebalancedAt : undefined;
        rollbackPatch.clusterRebalanceReason = Object.prototype.hasOwnProperty.call(currentMeta, 'clusterRebalanceReason') ? currentMeta.clusterRebalanceReason : undefined;

        const prevMachineId = typeof currentMeta.machineId === 'string' && currentMeta.machineId.trim()
            ? currentMeta.machineId.trim()
            : undefined;
        nextMeta.machineId = input.relocation.targetMachineId;
        if (input.relocation.targetHostName.trim()) {
            nextMeta.host = input.relocation.targetHostName.trim();
        }
        nextMeta.clusterManaged = input.relocation.targetClusterManaged;
        if (typeof input.relocation.leaseEpoch === 'number' && Number.isInteger(input.relocation.leaseEpoch) && input.relocation.leaseEpoch >= 1) {
            nextMeta.clusterLeaseEpoch = input.relocation.leaseEpoch;
        }
        if (prevMachineId && prevMachineId !== input.relocation.targetMachineId) {
            nextMeta.clusterRebalancedFrom = prevMachineId;
            nextMeta.clusterRebalancedAt = input.now;
            nextMeta.clusterRebalanceReason = 'engine_switch_relocate';
        }
    } else if (currentMeta.clusterManaged === true) {
        const prevEpoch = typeof currentMeta.clusterLeaseEpoch === 'number'
            && Number.isInteger(currentMeta.clusterLeaseEpoch)
            && currentMeta.clusterLeaseEpoch >= 1
            ? currentMeta.clusterLeaseEpoch
            : 1;
        rollbackPatch.clusterLeaseEpoch = Object.prototype.hasOwnProperty.call(currentMeta, 'clusterLeaseEpoch')
            ? currentMeta.clusterLeaseEpoch
            : undefined;
        nextMeta.clusterLeaseEpoch = prevEpoch + 1;
    }
    nextMeta.lifecycleState = 'running';
    delete nextMeta.archivedBy;
    delete nextMeta.archiveReason;
    nextMeta.sessionConfigState = 'verifying';
    delete nextMeta.sessionConfigStage;
    nextMeta.sessionConfigUpdatedAt = input.now;

    return { nextMeta, rollbackPatch };
}

async function transformSharedSessionMetadata<T>(
    sessionId: string,
    accountId: string,
    transform: (currentMeta: Record<string, unknown>) => { nextMeta: Record<string, unknown>; result: T; skipWrite?: boolean },
): Promise<T | null> {
    for (let attempt = 0; attempt < 3; attempt++) {
        const updated = await db.$transaction(async tx => {
            const current = await tx.session.findUnique({
                where: { id: sessionId },
                select: { id: true, accountId: true, metadata: true, metadataVersion: true, dataEncryptionKey: true },
            });
            if (!current || current.accountId !== accountId || !current.dataEncryptionKey) {
                return null;
            }
            return lmcAuth.withResourceKey(
                tx,
                { accountId, ownerKey: current.dataEncryptionKey, keyMode: 'sealed' },
                async key => {
                    const decrypted = decryptResourceJson(key, current.metadata);
                    const currentMeta: Record<string, unknown> = decrypted && typeof decrypted === 'object' && !Array.isArray(decrypted)
                        ? { ...(decrypted as Record<string, unknown>) }
                        : {};
                    const { nextMeta, result, skipWrite } = transform(currentMeta);
                    if (skipWrite) {
                        return { skipped: true as const, result };
                    }
                    const encryptedMeta = encryptResourceJson(key, nextMeta);
                    const nextVersion = current.metadataVersion + 1;
                    const cas = await tx.session.updateMany({
                        where: { id: sessionId, metadataVersion: current.metadataVersion },
                        data: { metadata: encryptedMeta, metadataVersion: nextVersion },
                    });
                    if (cas.count === 0) return 'conflict' as const;
                    return { skipped: false as const, encryptedMeta, nextVersion, result };
                },
            );
        });
        if (updated === 'conflict') continue;
        if (!updated) return null;
        if (updated.skipped) return updated.result;
        const updSeq = await allocateUserSeq(accountId);
        eventRouter.emitUpdate({
            userId: accountId,
            payload: buildUpdateSessionUpdate(
                sessionId,
                updSeq,
                randomKeyNaked(12),
                { value: updated.encryptedMeta, version: updated.nextVersion },
            ),
            recipientFilter: { type: 'all-interested-in-session', sessionId },
        });
        void notifySharedSession(accountId, sessionId);
        return updated.result;
    }
    return null;
}

export async function dispatchSharedDeviceRun(sessionId: string, opts?: { refresh?: boolean; replaceZombie?: boolean; autoReload?: boolean; expectedMcpRevision?: string }): Promise<void> {
    const run = await db.lmcDeviceRun.findUniqueOrThrow({ where: { sessionId } });
    const machine = await db.machine.findUniqueOrThrow({ where: { id: run.machineId } });
    try {
        const target = await sharedMachineTarget(run.hostOwnerId, run.machineId);
        const params = await db.$transaction(tx => lmcAuth.withResourceKey(
            tx,
            { accountId: run.hostOwnerId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
            key => encryptResourceJson(key, {
                sessionId,
                launchId: run.launchId,
                ...(opts?.refresh ? { refresh: true } : {}),
                ...(opts?.replaceZombie ? { replaceZombie: true } : {}),
                ...(opts?.autoReload ? { autoReload: true } : {}),
                ...(opts?.expectedMcpRevision ? { expectedMcpRevision: opts.expectedMcpRevision } : {}),
            }),
        ));
        let result: unknown;
        try {
            result = await target.timeout(100_000).emitWithAck('rpc-request', { method: `${run.machineId}:shared-runtime`, params });
        } catch {
            throw new AccessError(504, 'start_timeout', '宿主机启动会话超时，请确认设备在线后重试');
        }
        if (typeof result !== 'string') {
            throw new AccessError(409, 'start_failed', '设备未返回有效启动结果，请查看设备状态后重试');
        }
        const response = await db.$transaction(tx => lmcAuth.withResourceKey(tx, { accountId: run.hostOwnerId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' }, key => decryptResourceJson(key, result))) as { type?: unknown; sessionId?: unknown; error?: unknown } | null;
        if (response?.sessionId !== sessionId || response?.type !== 'success') {
            const limitInfo = extractConcurrencyLimitError(response?.error);
            if (limitInfo) {
                throw new AccessError(
                    409,
                    'concurrency_limit',
                    limitInfo.message,
                    limitInfo.scope
                        ? { concurrency: { scope: limitInfo.scope, current: limitInfo.current, limit: limitInfo.limit } }
                        : undefined,
                );
            }
            const hostError = typeof response?.error === 'string' && response.error.trim()
                ? response.error.trim().slice(0, 300)
                : null;
            throw new AccessError(409, 'start_failed', hostError ?? '设备未完成启动，请查看设备状态后重试');
        }
        await db.lmcDeviceRun.updateMany({ where: { sessionId, state: 'pending' }, data: { state: 'active' } });
    } catch (error) {
        await db.lmcDeviceRun.updateMany({
            where: { sessionId, launchId: run.launchId, state: { in: ['pending', 'claimed'] } },
            data: { state: 'inactive' },
        }).catch(() => {});
        throw error;
    }
}

async function cleanupFailedFreshSharedSession(sessionId: string): Promise<boolean> {
    return db.$transaction(async tx => {
        const session = await tx.session.findUnique({
            where: { id: sessionId },
            select: { id: true, seq: true, active: true },
        });
        if (!session || session.seq > 0 || session.active) return false;
        const messageCount = await tx.sessionMessage.count({ where: { sessionId } });
        if (messageCount > 0) return false;
        await tx.lmcResourcePolicy.deleteMany({ where: { kind: 'session', resourceId: sessionId } });
        await tx.lmcDeviceRun.deleteMany({ where: { sessionId } });
        await tx.session.deleteMany({ where: { id: sessionId, seq: 0, active: false } });
        return true;
    }).catch(() => false);
}

/**
 * Create and dispatch a shared-device worker run for an actor who holds live
 * execution permission on `machineId`. Used by cross-machine orchestration so
 * multi-machine shared members follow the exact same ACL, model policy,
 * auto-admin read grants, and cleanup-on-failure invariants as `/machines/:id/runs`.
 */
/**
 * Best-effort synchronization of a member's portable SSH keypair, personal PC
 * bindings, and Companion metadata onto a target host right before spawning or
 * rebalancing a session. Idempotent no-op when the host already has the latest version.
 */
async function isRestrictedNoSshSession(sessionId: string, accountId: string): Promise<boolean> {
    try {
        const session = await db.session.findUnique({
            where: { id: sessionId },
            select: { accountId: true, metadata: true, dataEncryptionKey: true },
        });
        if (!session || session.accountId !== accountId || !session.dataEncryptionKey) return false;
        const allowSsh = await db.$transaction((tx) => lmcAuth.withResourceKey(
            tx,
            { accountId: session.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
            (key) => shouldSyncPortableSshForSessionMetadata(decryptResourceJson(key, session.metadata)),
        ));
        return !allowSsh;
    } catch {
        // Fail closed when restricted-session status cannot be verified so personal SSH keys are never synced blindly.
        return true;
    }
}

export async function ensurePortableSshProfileOnHost(
    actorUserId: string,
    machineId: string,
    timeoutMs = 8_000,
): Promise<void> {
    const profile = portableSshStore.getProfile(actorUserId);
    if (!profile) return;
    if ((profile.syncedHostVersions[machineId] ?? 0) >= profile.version) return;
    // Never push portable SSH keys onto a non-portable pinned personal host.
    const isClusterHost = clusterStore.getMachineMode(machineId) === 'cluster';
    const explicitRole = machineRoleStore.getExplicitRole(machineId);
    if (!isClusterHost && explicitRole !== null && !isPortableSshHostRole(explicitRole)) {
        return;
    }
    try {
        const access = await accessTransaction(tx => requireMachineExecution(tx, actorUserId, machineId));
        const effectiveRole = resolveEffectiveMachineRole(explicitRole, access.machine.accountId !== actorUserId);
        if (!isClusterHost && !isPortableSshHostRole(effectiveRole)) {
            return;
        }
        const memberAccount = await db.account.findUnique({ where: { id: actorUserId }, select: { username: true } });
        const runtimeUsername = memberPolicyStore.resolveRuntimeUsername(actorUserId, memberAccount?.username);
        const target = await sharedMachineTarget(access.machine.accountId, machineId);
        const params = await db.$transaction(tx => lmcAuth.withResourceKey(
            tx,
            { accountId: access.machine.accountId, ownerKey: access.machine.dataEncryptionKey!, keyMode: 'sealed' },
            key => encryptResourceJson(key, {
                action: 'sync-profile',
                accountId: actorUserId,
                ...(runtimeUsername ? { accountUsername: runtimeUsername } : {}),
                version: profile.version,
                privateKeyPem: profile.privateKeyPem,
                publicKey: profile.publicKey,
                fingerprint: profile.fingerprint,
                devices: profile.devices,
            }),
        ));
        const raw = await target.timeout(timeoutMs).emitWithAck('rpc-request', { method: `${machineId}:shared-ssh`, params });
        if (typeof raw !== 'string') return;
        const res = await db.$transaction(tx => lmcAuth.withResourceKey(
            tx,
            { accountId: access.machine.accountId, ownerKey: access.machine.dataEncryptionKey!, keyMode: 'sealed' },
            key => decryptResourceJson(key, raw),
        )) as Record<string, unknown> | null;
        if (res && res.ok === true) {
            portableSshStore.markHostSynced(actorUserId, machineId, profile.version);
        }
    } catch {
        // Best-effort sync for offline or legacy agents.
    }
}

export async function createAndDispatchSharedWorkerRun(input: {
    actorId: string;
    machineId: string;
    engine: SharedMachineEngine;
    title?: string;
    project?: string;
    modelMode?: string;
    effortLevel?: string;
    permissionMode?: string;
    /** Orchestration hub; omitted for standalone (e.g. compute-cluster) sessions. */
    hubSessionId?: string;
    requestId: string;
    /** v2.9.0: stamp the session as compute-cluster managed; `overflowFallback` is scheduler-internal only. */
    cluster?: { leaseEpoch: number; overflowFallback?: boolean };
    fastMode?: boolean;
    /** Authoritative session role (`'worker'` only when invoked by a verified Hub session/device token). */
    sessionRole?: PolicySessionRole;
    /** Set only by the server-side chat robot; never taken from a client request. */
    botContext?: SharedRunBotContext;
    /** Set only by the server-side Reading Room Quick Ask endpoint; never taken from a client request. */
    quickAskContext?: SharedRunQuickAskContext;
    /** Marks an executive confidential session with per-session DEK encryption and zero cross-account/admin grants. */
    confidentialContext?: SharedRunConfidentialContext;
}): Promise<{ sessionId: string }> {
    const safePermissionMode = input.permissionMode && SHARED_PERMISSION_MODE_SET.has(input.permissionMode)
        ? input.permissionMode
        : undefined;
    const effectiveSessionRole: PolicySessionRole = (input.sessionRole === 'worker' && Boolean(input.hubSessionId))
        ? 'worker'
        : 'interactive';
    const allowDefaultOverflow = input.cluster?.overflowFallback === true;
    const access = await accessTransaction(tx =>
        requireMachineExecution(tx, input.actorId, input.machineId, input.engine, { allowDefaultOverflow }),
    );
    const actorAccount = await db.account.findUnique({ where: { id: input.actorId }, select: { role: true } });
    const actorRole = actorAccount?.role ?? 'member';
    assertModelSelectionAllowed({
        role: actorRole,
        policy: resolveEffectiveMemberPolicy(input.actorId, actorRole),
        engine: input.engine,
        modelMode: input.modelMode ?? null,
        effortLevel: input.effortLevel ?? null,
        fastMode: input.fastMode ?? null,
        sessionRole: effectiveSessionRole,
    });
    await sharedMachineTarget(access.machine.accountId, input.machineId);
    const confidentialContext: SharedRunConfidentialContext | undefined = input.confidentialContext?.mode === 'executive'
        ? { mode: 'executive' }
        : undefined;
    if (shouldSyncPortableSshForRun(input.botContext, input.quickAskContext, confidentialContext)) {
        await ensurePortableSshProfileOnHost(input.actorId, input.machineId).catch(() => {});
    }
    const botContext: SharedRunBotContext | undefined = input.botContext
        && (input.botContext.mode === 'group' || input.botContext.mode === 'dm')
        && typeof input.botContext.conversationId === 'string'
        ? { mode: input.botContext.mode, conversationId: input.botContext.conversationId.slice(0, 191) }
        : undefined;
    // A robot run without a readable marker would start as an ordinary, unrestricted session: refuse it.
    if (input.botContext && !botContext) throw new AccessError(400, 'invalid_input', '输入无效');
    const quickAskContext: SharedRunQuickAskContext | undefined = input.quickAskContext?.mode === 'quick_ask'
        ? { mode: 'quick_ask' }
        : undefined;
    if (input.quickAskContext && !quickAskContext) throw new AccessError(400, 'invalid_input', '输入无效');
    const created = await accessTransaction(async tx => {
        const current = await requireMachineExecution(tx, input.actorId, input.machineId, input.engine, { allowDefaultOverflow });
        const parentSession = input.hubSessionId
            ? await tx.session.findFirst({
                where: { id: input.hubSessionId, accountId: input.actorId },
                select: { id: true, metadata: true, dataEncryptionKey: true },
            })
            : null;
        if (input.hubSessionId && !parentSession) {
            throw new AccessError(404, 'hub_not_found', '指定的中枢会话不存在或不属于当前账号');
        }
        let inheritedProject = input.project?.trim() || undefined;
        let inheritedPermissionMode: string | undefined = safePermissionMode;
        if (parentSession?.dataEncryptionKey) {
            const parentMeta = await lmcAuth.withResourceKey(
                tx,
                { accountId: input.actorId, ownerKey: parentSession.dataEncryptionKey, keyMode: 'sealed' },
                (parentKey) => decryptResourceJson(parentKey, parentSession.metadata),
            ) as Record<string, unknown> | null;
            const parentOrch = parentMeta?.orchestration as { role?: unknown } | undefined;
            if (parentOrch?.role === 'worker') {
                throw new AccessError(403, 'worker_cannot_spawn', '执行单元不能再创建子执行单元，请向所属中枢汇报');
            }
            const parentSharedLaunch = parentMeta?.sharedLaunch as { project?: unknown; permissionMode?: unknown } | undefined;
            if (!inheritedProject) {
                if (typeof parentSharedLaunch?.project === 'string' && parentSharedLaunch.project.trim()) {
                    inheritedProject = parentSharedLaunch.project.trim();
                }
            }
            // Inherit parent Hub's permission mode when the worker spawn omitted an explicit permissionMode,
            // translating cross-engine full-autonomy tokens (`bypassPermissions` <-> `yolo`) without escalating beyond the Hub.
            if (!inheritedPermissionMode) {
                const rawParentPerm = (typeof parentMeta?.permissionMode === 'string' && parentMeta.permissionMode.trim())
                    ? parentMeta.permissionMode.trim()
                    : (typeof parentSharedLaunch?.permissionMode === 'string' && parentSharedLaunch.permissionMode.trim()
                        ? parentSharedLaunch.permissionMode.trim()
                        : '');
                if (rawParentPerm && SHARED_PERMISSION_MODE_SET.has(rawParentPerm)) {
                    if (input.engine === 'claude' && rawParentPerm === 'yolo') {
                        inheritedPermissionMode = 'bypassPermissions';
                    } else if ((input.engine === 'agy' || input.engine === 'codex') && rawParentPerm === 'bypassPermissions') {
                        inheritedPermissionMode = 'yolo';
                    } else {
                        inheritedPermissionMode = rawParentPerm;
                    }
                }
            }
        }
        const existing = await tx.lmcDeviceRun.findUnique({
            where: { accountId_requestId: { accountId: input.actorId, requestId: input.requestId } },
        });
        if (existing) {
            if (existing.machineId !== input.machineId || existing.engine !== input.engine) {
                throw new AccessError(409, 'request_conflict', '创建请求已用于另一台设备或引擎');
            }
            return { id: existing.sessionId, fresh: false, autoReadRecipients: [] as string[] };
        }
        const key = new Uint8Array(randomBytes(32));
        try {
            const sharedLaunch = {
                ...(inheritedProject ? { project: inheritedProject } : {}),
                ...(input.modelMode?.trim() ? { modelMode: input.modelMode.trim() } : {}),
                ...(input.effortLevel?.trim() ? { effortLevel: input.effortLevel.trim() } : {}),
                ...(inheritedPermissionMode ? { permissionMode: inheritedPermissionMode } : {}),
                ...(input.fastMode === true ? { fastMode: true } : {}),
            };
            const now = Date.now();
            const trimmedTitle = input.title?.trim();
            const normalizedTitle = trimmedTitle ? trimmedTitle.slice(0, 120) : undefined;
            const metadata = {
                ...(normalizedTitle ? { name: normalizedTitle, summary: { text: normalizedTitle, updatedAt: now } } : {}),
                flavor: input.engine,
                machineId: input.machineId,
                sharedDevice: true,
                ...(input.hubSessionId ? {
                    orchestration: {
                        role: 'worker',
                        hub: { sessionId: input.hubSessionId, boundAt: now, by: 'auto' },
                    },
                } : {}),
                ...(input.cluster ? { clusterManaged: true, clusterLeaseEpoch: input.cluster.leaseEpoch } : {}),
                ...(Object.keys(sharedLaunch).length > 0 ? { sharedLaunch } : {}),
                ...(botContext ? { dingtalkBot: botContext } : {}),
                ...(quickAskContext ? { loungeQuickAsk: quickAskContext } : {}),
                ...(confidentialContext ? { confidential: confidentialContext } : {}),
            };
            const ownerWrappedKey = new Uint8Array(await lmcAuth.wrapNewResourceKey(tx, input.actorId, key));
            const session = await tx.session.create({
                data: {
                    accountId: input.actorId,
                    tag: confidentialContext ? createConfidentialSessionTag() : randomUUID(),
                    metadata: encryptResourceJson(key, metadata),
                    metadataVersion: 1,
                    dataEncryptionKey: ownerWrappedKey,
                    active: false,
                },
            });
            await tx.lmcDeviceRun.create({
                data: {
                    sessionId: session.id,
                    accountId: input.actorId,
                    machineId: input.machineId,
                    hostOwnerId: current.machine.accountId,
                    engine: input.engine,
                    requestId: input.requestId,
                    launchId: randomUUID(),
                    policyVersion: current.version,
                },
            });
            await tx.lmcAccessAudit.create({
                data: {
                    actorId: input.actorId,
                    kind: 'machine',
                    targetId: input.machineId,
                    action: 'device.session.create',
                    after: {
                        sessionId: session.id,
                        engine: input.engine,
                        ...(input.hubSessionId ? { hubSessionId: input.hubSessionId, crossMachine: true } : {}),
                        ...(input.cluster ? { clusterManaged: true } : {}),
                        ...(confidentialContext ? { confidential: true } : {}),
                        ...(sharedLaunch.project ? { project: sharedLaunch.project } : {}),
                    },
                },
            });
            const autoCollabActions = ['read', 'send', 'stop', 'approve', 'configure'];
            const autoReadRecipients: string[] = [];
            // Confidential executive sessions NEVER re-wrap their DEK or grant auto-read to admins or host owners.
            if (!confidentialContext && current.machine.accountId !== input.actorId) {
                const candidates = await tx.account.findMany({
                    where: {
                        enabled: true,
                        id: { not: input.actorId },
                        OR: [{ role: 'admin' }, { id: current.machine.accountId }],
                    },
                    select: { id: true },
                });
                const envelopes: Array<{ accountId: string; keyEnvelope: Uint8Array<ArrayBuffer> }> = [];
                for (const recipient of candidates) {
                    try {
                        const wrapped = await lmcAuth.rewrapResourceKey(
                            tx,
                            { accountId: input.actorId, ownerKey: ownerWrappedKey, keyMode: 'sealed' },
                            recipient.id,
                        );
                        envelopes.push({ accountId: recipient.id, keyEnvelope: new Uint8Array(wrapped) });
                    } catch {
                        // Best-effort auto-admin envelope.
                    }
                }
                if (envelopes.length > 0) {
                    const policy = await tx.lmcResourcePolicy.create({
                        data: {
                            kind: 'session',
                            resourceId: session.id,
                            ownerAccountId: input.actorId,
                            version: 1,
                            adminManaged: false,
                        },
                    });
                    for (const item of envelopes) {
                        await tx.lmcResourceGrant.create({
                            data: {
                                policyId: policy.id,
                                accountId: item.accountId,
                                actions: autoCollabActions,
                                keyEnvelope: item.keyEnvelope,
                            },
                        });
                        autoReadRecipients.push(item.accountId);
                    }
                }
            }
            return { id: session.id, fresh: true, autoReadRecipients };
        } finally {
            key.fill(0);
        }
    });
    if (created.fresh) {
        try {
            if (botContext?.mode === 'group') input.botContext?.beforeGroupDispatch?.(created.id);
            await dispatchSharedDeviceRun(created.id);
        } catch (error) {
            const cleaned = await cleanupFailedFreshSharedSession(created.id);
            if (!cleaned && created.autoReadRecipients.length > 0) {
                const affected = Array.from(new Set([input.actorId, ...created.autoReadRecipients]));
                sharingChanges.emit('change', { kind: 'session', resourceId: created.id, accountIds: affected });
                notifySessionAccessChanged(created.id, created.autoReadRecipients);
            }
            throw error;
        }
        if (created.autoReadRecipients.length > 0) {
            const affected = Array.from(new Set([input.actorId, ...created.autoReadRecipients]));
            sharingChanges.emit('change', { kind: 'session', resourceId: created.id, accountIds: affected });
            notifySessionAccessChanged(created.id, created.autoReadRecipients);
        }
    }
    return { sessionId: created.id };
}

export async function resumeSharedWorkerRun(input: {
    actorId: string;
    hubSessionId: string;
    sessionId: string;
    machineId: string;
    modelMode?: string;
    effortLevel?: string;
    permissionMode?: string;
    sessionRole?: PolicySessionRole;
}): Promise<{ sessionId: string }> {
    const resumePlan = await accessTransaction(async tx => {
        const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId: input.sessionId } });
        if (!run || run.accountId !== input.actorId || run.machineId !== input.machineId) {
            throw new AccessError(404, 'not_found', '共享设备执行单元不存在或不属于目标设备');
        }
        const sessionRow = await tx.session.findUnique({
            where: { id: input.sessionId },
            select: { active: true, dataEncryptionKey: true, metadata: true, metadataVersion: true },
        });
        if (!sessionRow?.dataEncryptionKey) {
            throw new AccessError(403, 'resume_hub_mismatch', '无法校验目标执行单元的中枢归属，禁止唤醒');
        }
        const currentMeta = await lmcAuth.withResourceKey(
            tx,
            { accountId: input.actorId, ownerKey: sessionRow.dataEncryptionKey, keyMode: 'sealed' },
            (key) => decryptResourceJson(key, sessionRow.metadata),
        ) as Record<string, unknown> | null;
        const workerOrch = currentMeta?.orchestration as { role?: unknown; hub?: { sessionId?: unknown } } | undefined;
        if (workerOrch?.role !== 'worker' || workerOrch?.hub?.sessionId !== input.hubSessionId) {
            throw new AccessError(403, 'resume_hub_mismatch', '目标会话不是当前中枢绑定的执行单元，禁止唤醒或修改其运行配置');
        }
        const access = await requireMachineExecution(tx, run.accountId, run.machineId, run.engine);
        if (access.machine.accountId !== run.hostOwnerId) {
            throw new AccessError(409, 'device_changed', '设备归属已变化');
        }
        if (['pending', 'claimed'].includes(run.state) && Date.now() - run.updatedAt.getTime() < 120_000) {
            throw new AccessError(409, 'start_in_progress', '设备仍在启动此会话，请稍后再试；不会重复创建');
        }
        const actorAccount = await tx.account.findUnique({ where: { id: input.actorId }, select: { role: true } });
        const actorRole = actorAccount?.role ?? 'member';
        const effectiveSessionRole: PolicySessionRole = input.sessionRole ?? 'worker';
        if (input.modelMode || input.effortLevel) {
            assertModelSelectionAllowed({
                role: actorRole,
                policy: resolveEffectiveMemberPolicy(input.actorId, actorRole),
                engine: run.engine,
                modelMode: input.modelMode ?? null,
                effortLevel: input.effortLevel ?? null,
                fastMode: null,
                sessionRole: effectiveSessionRole,
            });
        }
        // Sanitize stale revoked worker launch overrides when Hub did not supply an explicit model/effort,
        // and persist any newly requested model/effort/permissionMode so the resumed runner starts cleanly.
        const sanitizedWorker = sanitizeSessionPolicyFieldsForRole({
            currentMeta: currentMeta ?? {},
            accountId: input.actorId,
            actorRole,
            engine: run.engine,
            sessionRole: effectiveSessionRole,
        });
        const shouldPersistMeta = Boolean(input.modelMode || input.effortLevel || input.permissionMode || sanitizedWorker.changed);
        if (shouldPersistMeta) {
            const safePermission = input.permissionMode && SHARED_PERMISSION_MODE_SET.has(input.permissionMode)
                ? input.permissionMode
                : undefined;
            const nextEncrypted = await lmcAuth.withResourceKey(
                tx,
                { accountId: input.actorId, ownerKey: sessionRow.dataEncryptionKey, keyMode: 'sealed' },
                (key) => {
                    const baseMeta = sanitizedWorker.nextMeta;
                    const prevLaunch = (baseMeta.sharedLaunch && typeof baseMeta.sharedLaunch === 'object' && !Array.isArray(baseMeta.sharedLaunch))
                        ? baseMeta.sharedLaunch as Record<string, unknown>
                        : {};
                    const nextMeta = {
                        ...baseMeta,
                        ...(input.modelMode?.trim() ? { modelMode: input.modelMode.trim() } : {}),
                        ...(input.effortLevel?.trim() ? { effortLevel: input.effortLevel.trim() } : {}),
                        sharedLaunch: {
                            ...prevLaunch,
                            ...(input.modelMode?.trim() ? { modelMode: input.modelMode.trim() } : {}),
                            ...(input.effortLevel?.trim() ? { effortLevel: input.effortLevel.trim() } : {}),
                            ...(safePermission ? { permissionMode: safePermission } : {}),
                        },
                    };
                    return encryptResourceJson(key, nextMeta);
                },
            );
            await tx.session.update({
                where: { id: input.sessionId },
                data: { metadata: nextEncrypted, metadataVersion: { increment: 1 } },
            });
        }
        await tx.lmcDeviceRun.update({
            where: { sessionId: input.sessionId },
            data: { state: 'pending', launchId: randomUUID(), policyVersion: access.version },
        });
        await tx.lmcAccessAudit.create({
            data: {
                actorId: input.actorId,
                kind: 'session',
                targetId: input.sessionId,
                action: 'device.session.resume',
                after: { machineId: input.machineId, hubSessionId: input.hubSessionId, crossMachine: true },
            },
        });
        return { replaceZombie: !sessionRow.active };
    });
    await dispatchSharedDeviceRun(input.sessionId, { replaceZombie: resumePlan.replaceZombie });
    return { sessionId: input.sessionId };
}

export type ResumeSessionResult = {
    type: 'success';
    sessionId: string;
    machineId?: string;
    previousMachineId?: string;
    leaseEpoch?: number;
    reason?: string;
};

/**
 * Brings an ended session back on behalf of `actorId`, who must hold `send` on it. One path for the
 * web route and the chat robot:
 *   - a session its owner runs directly on their own machine is resumed by that machine's daemon;
 *   - a shared-device or cluster session is moved to a healthy node of its owner's pool when needed,
 *     re-authorized against live machine and engine permissions, and dispatched.
 * Every refusal is an `AccessError` written for end users.
 *
 * `keepHost` (server-internal, never taken from a request) resumes a shared-device session on the
 * machine it already lives on or not at all. Shared group sessions use it: they run on an admin
 * account, whose reach is every compute pool, and must not drift out of the shared one.
 */
export async function resumeSessionForActor(input: { actorId: string; sessionId: string; keepHost?: boolean }): Promise<ResumeSessionResult> {
    const { actorId, sessionId } = input;
    // A session shared by its existing owner keeps the owner's native
    // runner. The caller receives neither the machine key nor token.
    if (!await db.lmcDeviceRun.findUnique({ where: { sessionId } })) {
        let delivery: Promise<unknown> | undefined;
        const machine = await accessTransaction(async tx => {
            const { session } = await requireSessionAction(tx, actorId, sessionId, 'send');
            if (!session.dataEncryptionKey) throw new AccessError(409, 'legacy_key', '旧会话不支持协作恢复');
            const metadata = await lmcAuth.withResourceKey(tx, { accountId: session.accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' }, key => decryptResourceJson(key, session.metadata)) as Record<string, unknown>;
            if (typeof metadata.machineId !== 'string') throw new AccessError(409, 'machine_missing', '此会话没有可恢复的设备');
            const host = await tx.machine.findUnique({ where: { id: metadata.machineId } });
            if (!host?.dataEncryptionKey || host.accountId !== session.accountId) throw new AccessError(403, 'host_mismatch', '会话与设备归属不匹配');
            const target = await sharedMachineTarget(host.accountId, host.id);
            const params = await lmcAuth.withResourceKey(tx, { accountId: host.accountId, ownerKey: host.dataEncryptionKey, keyMode: 'sealed' }, key => encryptResourceJson(key, { sessionId }));
            delivery = target.timeout(100_000).emitWithAck('rpc-request', { method: `${host.id}:resume-happy-session`, params });
            void delivery.catch(() => {});
            await tx.lmcAccessAudit.create({ data: { actorId, kind: 'session', targetId: sessionId, action: 'session.resume' } });
            return host;
        });
        let result: unknown;
        try { result = await delivery; } catch { throw new AccessError(504, 'resume_unconfirmed', '恢复结果尚未确认，请查看会话状态'); }
        const response = await db.$transaction(tx => lmcAuth.withResourceKey(tx, { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' }, key => decryptResourceJson(key, result as string))) as any;
        if (response?.type !== 'success' || response.sessionId !== sessionId) {
            const limitInfo = extractConcurrencyLimitError(response?.errorMessage ?? response?.error);
            if (limitInfo) {
                throw new AccessError(
                    409,
                    'concurrency_limit',
                    limitInfo.message,
                    limitInfo.scope
                        ? { concurrency: { scope: limitInfo.scope, current: limitInfo.current, limit: limitInfo.limit } }
                        : undefined,
                );
            }
            const hostError = typeof (response?.errorMessage ?? response?.error) === 'string' && String(response?.errorMessage ?? response?.error).trim()
                ? String(response?.errorMessage ?? response?.error).trim().slice(0, 300)
                : null;
            throw new AccessError(409, 'resume_failed', hostError ?? '设备未能恢复此会话，请检查设备状态');
        }
        return { type: 'success', sessionId };
    }
    // v2.9.0: cluster sessions fail over / rebalance to the optimal healthy node on resume.
    // Sanitize stale revoked interactive model/effort/fastMode overrides up front so BOTH
    // cluster rebalance and same-host resume launch cleanly under current member policy.
    const resumeContext = await accessTransaction(async tx => {
        await requireSessionAction(tx, actorId, sessionId, 'send');
        const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId }, select: { accountId: true, engine: true } });
        if (!run) return null;
        const ownerAccount = await tx.account.findUnique({ where: { id: run.accountId }, select: { role: true } });
        return {
            runAccountId: run.accountId,
            engine: run.engine,
            actorRole: (ownerAccount?.role as AccountRole) ?? 'member',
        };
    });
    if (resumeContext && resumeContext.actorRole !== 'admin') {
        await transformSharedSessionMetadata(sessionId, resumeContext.runAccountId, (currentMeta) => {
            const sanitized = sanitizeInteractiveSessionPolicyFields(
                currentMeta,
                resumeContext.runAccountId,
                resumeContext.actorRole,
                resumeContext.engine,
            );
            return { nextMeta: sanitized.nextMeta, result: sanitized.changed, skipWrite: !sanitized.changed };
        }).catch(() => {});
    }
    const rebalanced = input.keepHost ? null : await rebalanceClusterRun({
        actorId,
        sessionId,
        dispatch: (id) => dispatchSharedDeviceRun(id),
        patchMetadata: patchSharedSessionRefreshMetadata,
        syncPortableSsh: async (accountId, targetMachineId) => {
            if (await isRestrictedNoSshSession(sessionId, accountId)) return;
            await ensurePortableSshProfileOnHost(accountId, targetMachineId);
        },
    }).catch((error) => {
        // Rebalance is best-effort: fall through on machine/engine revocation so the
        // revocation drain handler below can seamlessly relocate onto a remaining authorized host.
        if (
            error instanceof AccessError
            && error.status === 403
            && error.code !== 'device_forbidden'
            && error.code !== 'engine_forbidden'
        ) {
            throw error;
        }
        return null;
    });
    if (rebalanced) {
        return { type: 'success', sessionId, machineId: rebalanced.machineId, previousMachineId: rebalanced.previousMachineId, leaseEpoch: rebalanced.leaseEpoch, reason: rebalanced.reason };
    }
    let resumePlan: { replaceZombie: boolean; runAccountId: string; engine: string; actorRole: AccountRole };
    try {
        resumePlan = await accessTransaction(async tx => {
            await requireSessionAction(tx, actorId, sessionId, 'send');
            const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId } });
            if (!run) throw new AccessError(404, 'not_found', '共享设备会话不存在');
            const sessionRow = await tx.session.findUnique({ where: { id: sessionId }, select: { active: true } });
            const existingDefaultOverflow = clusterStore.getMachineMode(run.machineId) === 'cluster'
                && clusterStore.getMachinePoolId(run.machineId) === DEFAULT_CLUSTER_POOL_ID;
            const access = await requireMachineExecution(tx, run.accountId, run.machineId, run.engine, {
                allowDefaultOverflow: existingDefaultOverflow,
            });
            if (access.machine.accountId !== run.hostOwnerId) throw new AccessError(409, 'device_changed', '设备归属已变化');
            if (['pending', 'claimed'].includes(run.state) && Date.now() - run.updatedAt.getTime() < 120_000) throw new AccessError(409, 'start_in_progress', '设备仍在启动此会话，请稍后再试；不会重复创建');
            const ownerAccount = await tx.account.findUnique({ where: { id: run.accountId }, select: { role: true } });
            await tx.lmcDeviceRun.update({ where: { sessionId }, data: { state: 'pending', launchId: randomUUID(), policyVersion: access.version } });
            await tx.lmcAccessAudit.create({ data: { actorId, kind: 'session', targetId: sessionId, action: 'device.session.resume' } });
            return {
                replaceZombie: sessionRow ? !sessionRow.active : false,
                runAccountId: run.accountId,
                engine: run.engine,
                actorRole: (ownerAccount?.role as AccountRole) ?? 'member',
            };
        });
    } catch (error) {
        if (
            !input.keepHost
            && error instanceof AccessError
            && error.status === 403
            && (error.code === 'device_forbidden' || error.code === 'engine_forbidden')
        ) {
            const drainHandler = getRevokedResumeDrainHandler();
            if (drainHandler) {
                const drained = await drainHandler({
                    actorId,
                    sessionId,
                    dispatch: (id, opts) => dispatchSharedDeviceRun(id, opts),
                });
                if (drained) {
                    return { type: 'success', ...drained };
                }
            }
        }
        throw error;
    }
    await dispatchSharedDeviceRun(sessionId, { replaceZombie: resumePlan.replaceZombie });
    return { type: 'success', sessionId };
}

export interface CompanionStatusAttestationProfile {
    version: number;
    fingerprint: string;
    devices: Array<{
        alias: string;
        host: string;
        port: number;
        companion?: { transport?: string };
    }>;
}

export function resolveVerifiedHostFromCompanionStatus(params: {
    alias: string;
    result: Record<string, unknown>;
    probedFingerprint?: string | null;
    snapshotFingerprint?: string | null;
    preProfile?: CompanionStatusAttestationProfile | null;
    postProfile?: CompanionStatusAttestationProfile | null;
}): { host: string; port: number } | null {
    const { alias, result, probedFingerprint, snapshotFingerprint, preProfile, postProfile } = params;
    if (result.ok !== true || result.online !== true || !postProfile) return null;

    const liveDevice = (result.device && typeof result.device === 'object')
        ? (result.device as { alias?: unknown; host?: unknown; port?: unknown; companion?: { transport?: unknown } })
        : null;
    const targetAliasLower = alias.trim().toLowerCase();
    const liveAlias = typeof liveDevice?.alias === 'string' ? liveDevice.alias.trim().toLowerCase() : '';
    const liveHost = typeof liveDevice?.host === 'string' ? liveDevice.host.trim() : '';
    const livePort = typeof liveDevice?.port === 'number' && Number.isInteger(liveDevice.port) && liveDevice.port >= 1 && liveDevice.port <= 65535
        ? liveDevice.port
        : null;
    if (
        !liveAlias
        || liveAlias !== targetAliasLower
        || !liveHost
        || livePort === null
        || liveDevice?.companion?.transport !== 'ssh_tunnel'
    ) {
        return null;
    }

    // Require the keypair fingerprint bound directly to the probed SSH tunnel (and match snapshot if present).
    const fp = typeof probedFingerprint === 'string' ? probedFingerprint.trim() : '';
    const snapFp = typeof snapshotFingerprint === 'string' ? snapshotFingerprint.trim() : '';
    if (!fp || fp === 'unknown' || fp !== postProfile.fingerprint.trim()) {
        return null;
    }
    if (snapFp && snapFp !== fp) {
        return null;
    }

    const matchedPost = postProfile.devices.find((d) => d.alias.trim().toLowerCase() === targetAliasLower);
    if (!matchedPost || matchedPost.companion?.transport !== 'ssh_tunnel') {
        return null;
    }
    if (matchedPost.host.trim().toLowerCase() !== liveHost.toLowerCase() || matchedPost.port !== livePort) {
        return null;
    }

    // Require a saved portableVersion matching postProfile and monotonic non-rolled-back continuity with preProfile.
    if (typeof result.portableVersion !== 'number' || result.portableVersion !== postProfile.version) {
        return null;
    }
    if (preProfile) {
        if (preProfile.fingerprint.trim() !== postProfile.fingerprint.trim()) {
            return null;
        }
        const matchedPre = preProfile.devices.find((d) => d.alias.trim().toLowerCase() === targetAliasLower);
        if (
            matchedPre
            && (matchedPre.host.trim().toLowerCase() !== liveHost.toLowerCase() || matchedPre.port !== livePort)
        ) {
            return null;
        }
        if (postProfile.version < preProfile.version || postProfile.version > preProfile.version + 1) {
            return null;
        }
    }

    return { host: matchedPost.host, port: matchedPost.port };
}

export function registerDeviceRunRoutes(app: FastifyInstance, deps: { enabled: () => boolean; origin: string }) {
    app.register(async scope => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (!deps.enabled()) return reply.code(404).send({ error: '多账号功能尚未启用' });
            if (req.headers.origin && req.headers.origin !== deps.origin) return reply.code(403).send({ error: '请求来源无效' });
        });
        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({
                    error: error.message,
                    code: error.code,
                    ...(error.details ?? {}),
                });
            }
            if (error instanceof z.ZodError) return reply.code(400).send({ error: '输入无效' });
            return reply.code(500).send({ error: '设备操作未完成，请稍后重试' });
        });
        const identity = async (header: string | undefined, kind: 'web' | 'device' | 'session' | readonly ('web' | 'device' | 'session')[]) => {
            const parsed = parseBearerAuthorization(header);
            const verified = parsed.token ? await lmcAuth.verifyToken(parsed.token) : null;
            const allowed = Array.isArray(kind) ? kind : [kind];
            if (!verified || !allowed.includes(verified.kind as 'web' | 'device' | 'session')) {
                throw new AccessError(401, 'identity_required', '登录身份不匹配');
            }
            return verified;
        };
        scope.get('/v1/lmc/shared-machines', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const scope = actor.kind === 'session' ? parseRuntimeScope(actor.extras) : null;
            const lead = scope?.specialistService ? await requireLeadRun(scope, actor.userId) : null;
            if (lead && !scope?.allowChildWorkers) throw new AccessError(403, 'worker_recursion_forbidden', '执行节点无权查看设备');
            const [policies, actorActiveSessions] = await Promise.all([
                db.lmcResourcePolicy.findMany({ where: { kind: 'machine', grants: { some: { accountId: actor.userId } } }, include: { grants: { where: { accountId: actor.userId } } } }),
                db.session.findMany({ where: { accountId: actor.userId, active: true }, select: { id: true } }),
            ]);
            const actorSessionIds = new Set(actorActiveSessions.map((s) => s.id));
            const actorActiveCountByMachineId = new Map<string, number>();
            if (actorSessionIds.size > 0) {
                const activeRuns = await db.lmcDeviceRun.findMany({
                    where: { accountId: actor.userId, sessionId: { in: Array.from(actorSessionIds) } },
                    select: { machineId: true },
                });
                for (const run of activeRuns) {
                    actorActiveCountByMachineId.set(run.machineId, (actorActiveCountByMachineId.get(run.machineId) ?? 0) + 1);
                }
            }
            const liveActorMemory = getAccountLiveSessionMemoryMap(actor.userId);
            const result: SharedMachineListEntry[] = [];
            // v2.9.0: merge explicit pinned grants with admin-owned cluster machines for cluster-enabled actors.
            const actorAccount = await db.account.findUnique({ where: { id: actor.userId }, select: { id: true, enabled: true, role: true } });
            const clusterEntries = new Map<string, string[]>();
            if (!lead && actorAccount?.enabled) {
                const clusterIds = clusterStore.listClusterMachineIds();
                if (clusterIds.length > 0) {
                    const clusterMachines = await db.machine.findMany({ where: { id: { in: clusterIds }, accountId: { not: actor.userId } }, select: { id: true, accountId: true, dataEncryptionKey: true } });
                    // Resolved once; a failed lookup lists no cluster machine at all (fail-closed).
                    const actorPool = await resolveAccountClusterPoolAccess(actorAccount.id, actorAccount.role).then((poolAccess) => ({ poolAccess }), () => null);
                    for (const cm of actorPool ? clusterMachines : []) {
                        const engines = await db.$transaction(tx => resolveClusterMachineEngines(tx, actorAccount, cm, actorPool!)).catch(() => null);
                        if (engines && engines.length > 0) clusterEntries.set(cm.id, ['read', ...engines.map((e) => `execute:${e}`)]);
                    }
                }
            }
            const entries: Array<{ machineId: string; ownerAccountId: string | null; rawActions: string[]; source: 'grant' | 'cluster' | 'both' }> = [];
            if (lead) {
                const hosts = await db.machine.findMany({
                    where: { account: { enabled: true, role: 'admin' },
                        OR: [...(sharedLeadAudience(lead.spec.audience) ? [] : [{ accountId: lead.spec.ownerAccountId }]),
                            { id: lead.run.executionSnapshot!.machineId }] },
                    select: { id: true, accountId: true },
                });
                for (const host of hosts) entries.push({ machineId: host.id, ownerAccountId: host.accountId,
                    rawActions: ['read', ...SHARED_MACHINE_ENGINES.map(e => `execute:${e}`)], source: 'grant' });
            }
            for (const policy of lead ? [] : policies) {
                const grantActions = Array.isArray(policy.grants[0]?.actions) ? (policy.grants[0].actions as string[]) : [];
                const cluster = clusterEntries.get(policy.resourceId);
                if (cluster) {
                    clusterEntries.delete(policy.resourceId);
                    const merged = grantActions.includes('read') ? Array.from(new Set([...grantActions, ...cluster])) : cluster;
                    entries.push({ machineId: policy.resourceId, ownerAccountId: null, rawActions: merged, source: grantActions.includes('read') ? 'both' : 'cluster' });
                } else {
                    entries.push({ machineId: policy.resourceId, ownerAccountId: policy.ownerAccountId, rawActions: grantActions, source: 'grant' });
                }
            }
            for (const [machineId, rawActions] of clusterEntries) {
                entries.push({ machineId, ownerAccountId: null, rawActions, source: 'cluster' });
            }
            const allowedClusterEngines = new Set<SharedMachineEngine>();
            let clusterOnline = 0;
            let clusterTotal = 0;
            const clusterAvailable = new Set<SharedMachineEngine>();
            const clusterCatalogs: Partial<Record<SharedMachineEngine, unknown>> = {};
            const activeClusterBreakers = clusterBreakers.activeKeys();
            const cachedQuotaByMachine = getCachedTeamQuotaByMachine();
            const trafficBindings = trafficEgressStore.getAllBindings();
            const trafficProfilesById = new Map(trafficEgressStore.listEgresses().map((p) => [p.id, p]));
            for (const entry of entries) {
                const rawActions = entry.rawActions;
                if (!rawActions.includes('read')) continue;
                const machine = await db.machine.findUnique({ where: { id: entry.machineId } });
                if (!machine?.dataEncryptionKey) continue;
                if (entry.ownerAccountId !== null && machine.accountId !== entry.ownerAccountId) continue;
                const { metadata, daemonState } = await db.$transaction(tx => lmcAuth.withResourceKey(tx, { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' }, key => {
                    const meta = decryptResourceJson(key, machine.metadata) as Record<string, unknown>;
                    let state: unknown = null;
                    if (machine.daemonState) {
                        try {
                            state = decryptResourceJson(key, machine.daemonState);
                        } catch {
                            state = null;
                        }
                    }
                    return { metadata: meta, daemonState: state };
                }));
                const isMachineActive = machine.active && Date.now() - machine.lastActiveAt.getTime() < 90_000;
                const resources = !lead && isMachineActive
                    ? filterSharedMachineResources(daemonState, actorSessionIds, liveActorMemory)
                    : undefined;
                const host = typeof metadata.host === 'string' && metadata.host.trim() ? metadata.host.trim() : undefined;
                const displayName = typeof metadata.displayName === 'string' && metadata.displayName.trim() ? metadata.displayName.trim() : undefined;
                const agentVersion = typeof metadata.happyCliVersion === 'string' ? metadata.happyCliVersion : undefined;
                const allowedEngines = resolveAllowedMachineEngines(rawActions);
                const rawCatalogs = metadata.modelCatalogs && typeof metadata.modelCatalogs === 'object' && !Array.isArray(metadata.modelCatalogs)
                    ? metadata.modelCatalogs as Record<string, unknown>
                    : null;
                const rawAvailability = metadata.cliAvailability && typeof metadata.cliAvailability === 'object' && !Array.isArray(metadata.cliAvailability)
                    ? metadata.cliAvailability as Record<string, unknown>
                    : null;
                let filteredModelCatalogs: Record<string, unknown> | undefined;
                if (rawCatalogs && allowedEngines.length > 0) {
                    const out: Record<string, unknown> = {};
                    for (const eng of allowedEngines) {
                        if (rawCatalogs[eng] !== undefined) out[eng] = rawCatalogs[eng];
                    }
                    if (Object.keys(out).length > 0) filteredModelCatalogs = out;
                }
                const filteredCliAvailability = buildSharedMachineCliAvailability(
                    rawAvailability,
                    rawCatalogs,
                    rawActions,
                    allowedEngines,
                );
                const rawConcurrency = metadata.concurrencyLimits && typeof metadata.concurrencyLimits === 'object' && !Array.isArray(metadata.concurrencyLimits)
                    ? metadata.concurrencyLimits as Record<string, unknown>
                    : null;
                const isValidLimit = (value: unknown): value is number =>
                    typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 200;
                const concurrencyLimits: SharedMachineConcurrencyLimits | undefined = rawConcurrency
                    && isValidLimit(rawConcurrency.sharedAccount)
                    && isValidLimit(rawConcurrency.machineTotal)
                    ? { accountLimit: rawConcurrency.sharedAccount, machineTotalLimit: rawConcurrency.machineTotal }
                    : undefined;
                const binding = trafficBindings[machine.id] ?? null;
                const profile = binding ? (trafficProfilesById.get(binding.egressId) ?? null) : null;
                const nodeEgress = isMachineActive
                    ? parseClusterEgress({
                        daemonState,
                        metadata,
                        liveQuotaSnapshot: cachedQuotaByMachine.get(machine.id) ?? null,
                        trafficBinding: binding,
                        trafficProfile: profile,
                        cliAvailability: filteredCliAvailability,
                    })
                    : null;
                const egressStatus: Partial<Record<SharedMachineEngine, SharedMachineEgressStatus>> = {};
                if (nodeEgress) {
                    for (const eng of allowedEngines) {
                        const st = nodeEgress.engines[eng]?.status;
                        if (st) egressStatus[eng] = st;
                    }
                }
                const quotaHeadroom = isMachineActive
                    ? buildSharedMachineQuotaHeadroom({
                        daemonState,
                        metadata,
                        liveQuotaSnapshot: cachedQuotaByMachine.get(machine.id) ?? null,
                        allowedEngines,
                    })
                    : {};
                const daemonStateRecord = daemonState && typeof daemonState === 'object' && !Array.isArray(daemonState)
                    ? daemonState as Record<string, unknown>
                    : null;
                const rawDaemonResources = daemonStateRecord?.resources && typeof daemonStateRecord.resources === 'object' && !Array.isArray(daemonStateRecord.resources)
                    ? daemonStateRecord.resources as {
                        memory?: { totalBytes: number; availableBytes: number };
                        cpu?: { cores: number; usagePct: number; load1m?: number };
                    }
                    : null;
                const hardwareHeadroom = isMachineActive
                    ? sanitizeHardwareHeadroom(summarizeHardwareHeadroom(rawDaemonResources))
                    : null;
                result.push({
                    id: machine.id,
                    name: String(displayName ?? host ?? '共享设备'),
                    ...(host ? { host } : {}),
                    ...(displayName ? { displayName } : {}),
                    platform: String(metadata.platform ?? ''),
                    deviceRole: resolveEffectiveMachineRole(machineRoleStore.getExplicitRole(machine.id), true),
                    active: isMachineActive,
                    lastActiveAt: machine.lastActiveAt.getTime(),
                    canExecute: allowedEngines.length > 0,
                    allowedEngines,
                    ...(agentVersion ? { agentVersion } : {}),
                    ...(filteredCliAvailability !== undefined ? { cliAvailability: filteredCliAvailability } : {}),
                    ...(filteredModelCatalogs !== undefined ? { modelCatalogs: filteredModelCatalogs } : {}),
                    ...(concurrencyLimits ? { concurrencyLimits } : {}),
                    currentAccountActive: actorActiveCountByMachineId.get(machine.id) ?? 0,
                    ...(resources ? { resources } : {}),
                    ...(Object.keys(egressStatus).length > 0 ? { egressStatus } : {}),
                    ...(Object.keys(quotaHeadroom).length > 0 ? { quotaHeadroom } : {}),
                    ...(hardwareHeadroom ? { hardwareHeadroom } : {}),
                    clusterMode: clusterStore.getMachineMode(machine.id),
                    accessSource: entry.source,
                });
                if (entry.source !== 'grant') {
                    clusterTotal += 1;
                    if (isMachineActive) clusterOnline += 1;
                    const machineTripped = activeClusterBreakers.has(machineBreakerKey(machine.id));
                    for (const eng of allowedEngines) {
                        allowedClusterEngines.add(eng);
                        const engEgress = nodeEgress?.engines[eng]?.status;
                        const egressBlocked = engEgress === 'unreachable' || engEgress === 'region_restricted';
                        const engineTripped = activeClusterBreakers.has(engineBreakerKey(machine.id, eng));
                        if (isMachineActive && filteredCliAvailability?.[eng] && !machineTripped && !engineTripped && !egressBlocked) {
                            clusterAvailable.add(eng);
                            if (clusterCatalogs[eng] === undefined && rawCatalogs?.[eng] !== undefined) clusterCatalogs[eng] = rawCatalogs[eng];
                        }
                    }
                }
            }
            const clusterAllowed = actorAccount?.enabled
                ? (actorAccount.role === 'admin'
                    ? [...SHARED_MACHINE_ENGINES]
                    : memberPolicyStore.isApprovalPending(actorAccount.id)
                        ? []
                        : resolveEffectiveMemberPolicy(actorAccount.id, actorAccount.role as AccountRole).clusterAccess.engines)
                : [];
            const cluster = clusterAllowed.length > 0 || clusterTotal > 0
                ? {
                    enabled: clusterAllowed.length > 0,
                    allowedEngines: SHARED_MACHINE_ENGINES.filter((e) => clusterAllowed.includes(e) || allowedClusterEngines.has(e)),
                    onlineNodeCount: clusterOnline,
                    totalNodeCount: clusterTotal,
                    availableEngines: SHARED_MACHINE_ENGINES.filter((e) => clusterAvailable.has(e)),
                    ...(Object.keys(clusterCatalogs).length > 0 ? { modelCatalogs: clusterCatalogs } : {}),
                }
                : undefined;
            const callerModelPolicy = actorAccount?.enabled && actorAccount.role !== 'admin'
                ? resolveEffectiveMemberPolicy(actorAccount.id, actorAccount.role as AccountRole).modelPolicy
                : undefined;
            // v2.10.56: regular members get opaque cloud-node labels and status-only telemetry;
            // admin / co_admin keep the full payload unchanged.
            const isRegularMember = actorAccount?.role === 'member';
            if (lead) return { machines: sanitizeSharedMachineListForMember(result) };
            const machines = isRegularMember ? sanitizeSharedMachineListForMember(result) : result;
            const clusterView = cluster && isRegularMember ? maskMemberClusterNodeCounts(cluster) : cluster;
            return {
                machines,
                ...(clusterView ? { cluster: clusterView } : {}),
                ...(callerModelPolicy ? { modelPolicy: callerModelPolicy } : {}),
            };
        });

        scope.get('/v1/lmc/machines/hardware', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const ownedMachines = await db.machine.findMany({
                where: { accountId: actor.userId },
                select: { id: true, active: true, lastActiveAt: true, daemonState: true, dataEncryptionKey: true },
            });
            const hardwareByMachine: Record<string, AdminHardwareHeadroom> = {};
            for (const machine of ownedMachines) {
                if (!machine.active || !machine.daemonState || !machine.dataEncryptionKey) continue;
                let daemonState: Record<string, unknown> | null = null;
                try {
                    const decrypted = await db.$transaction(tx => lmcAuth.withResourceKey(
                        tx,
                        { accountId: actor.userId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                        key => decryptResourceJson(key, machine.daemonState!),
                    ));
                    daemonState = decrypted && typeof decrypted === 'object' && !Array.isArray(decrypted)
                        ? decrypted as Record<string, unknown>
                        : null;
                } catch {
                    continue;
                }
                const rawResources = daemonState?.resources && typeof daemonState.resources === 'object' && !Array.isArray(daemonState.resources)
                    ? daemonState.resources as {
                        memory?: { totalBytes: number; availableBytes: number };
                        cpu?: { cores: number; usagePct: number; load1m?: number };
                    }
                    : null;
                const summary = summarizeHardwareHeadroom(rawResources);
                if (summary) hardwareByMachine[machine.id] = summary;
            }
            return { machines: hardwareByMachine };
        });

        scope.get('/v1/lmc/machines/roles', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const [ownedMachines, sharedPolicies] = await Promise.all([
                db.machine.findMany({
                    where: { accountId: actor.userId },
                    select: { id: true },
                }),
                db.lmcResourcePolicy.findMany({
                    where: { kind: 'machine' },
                    select: {
                        resourceId: true,
                        ownerAccountId: true,
                        grants: { select: { accountId: true, actions: true } },
                    },
                }),
            ]);
            const grantedMachineIds = new Set<string>();
            const accessibleIds = new Set<string>(ownedMachines.map((m) => m.id));
            for (const pol of sharedPolicies) {
                const activeGrants = pol.grants.filter((g) => Array.isArray(g.actions) && (g.actions as string[]).includes('read'));
                if (activeGrants.length > 0) grantedMachineIds.add(pol.resourceId);
                if (activeGrants.some((g) => g.accountId === actor.userId)) {
                    accessibleIds.add(pol.resourceId);
                }
            }
            const explicit = machineRoleStore.getAllExplicitRoles();
            const roles: Record<string, MachineDeviceRole> = {};
            for (const id of accessibleIds) {
                roles[id] = resolveEffectiveMachineRole(explicit[id], grantedMachineIds.has(id));
            }
            return { roles };
        });

        scope.put('/v1/lmc/machines/:id/role', { bodyLimit: 1024 }, async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device']);
            const { id: machineId } = idSchema.parse(req.params);
            const input = z.object({ role: MachineDeviceRoleSchema }).strict().parse(req.body);
            const [actorAccount, machine] = await Promise.all([
                db.account.findUnique({ where: { id: actor.userId }, select: { enabled: true, role: true } }),
                db.machine.findUnique({ where: { id: machineId }, select: { id: true, accountId: true } }),
            ]);
            if (!actorAccount?.enabled) {
                throw new AccessError(403, 'account_disabled', '当前账号已停用');
            }
            if (!machine) {
                throw new AccessError(404, 'machine_not_found', '设备不存在');
            }
            if (machine.accountId !== actor.userId && actorAccount.role !== 'admin') {
                throw new AccessError(403, 'machine_role_forbidden', '仅设备拥有者或管理员可设置设备用途');
            }
            const before = machineRoleStore.getExplicitRole(machineId);
            const role = machineRoleStore.setRole(machineId, input.role, actor.userId);
            await db.lmcAccessAudit.create({
                data: {
                    actorId: actor.userId,
                    kind: 'machine',
                    targetId: machineId,
                    action: 'machine.role.update',
                    before: before ? { role: before } : undefined,
                    after: { role },
                },
            }).catch(() => {});
            return { machineId, role };
        });

        scope.get('/v1/lmc/machines/:id/projects', async req => {
            const actor = await identity(req.headers.authorization, 'web');
            const { id: machineId } = idSchema.parse(req.params);
            const access = await accessTransaction(tx => requireMachineExecution(tx, actor.userId, machineId));
            const memberAccount = await db.account.findUnique({ where: { id: actor.userId }, select: { username: true } });
            const runtimeUsername = memberPolicyStore.resolveRuntimeUsername(actor.userId, memberAccount?.username);
            try {
                const target = await sharedMachineTarget(access.machine.accountId, machineId);
                const params = await db.$transaction(tx => lmcAuth.withResourceKey(
                    tx,
                    { accountId: access.machine.accountId, ownerKey: access.machine.dataEncryptionKey!, keyMode: 'sealed' },
                    key => encryptResourceJson(key, {
                        accountId: actor.userId,
                        ...(runtimeUsername ? { accountUsername: runtimeUsername } : {}),
                    }),
                ));
                const raw = await target.timeout(15_000).emitWithAck('rpc-request', { method: `${machineId}:shared-projects`, params });
                const response = await db.$transaction(tx => lmcAuth.withResourceKey(
                    tx,
                    { accountId: access.machine.accountId, ownerKey: access.machine.dataEncryptionKey!, keyMode: 'sealed' },
                    key => decryptResourceJson(key, raw),
                )) as { workspaceRoot?: string; projects?: Array<{ name: string; path: string; isDefault?: boolean }> } | null;
                if (response && Array.isArray(response.projects)) {
                    return {
                        workspaceRoot: typeof response.workspaceRoot === 'string' ? response.workspaceRoot : '',
                        projects: response.projects,
                    };
                }
            } catch {
                // Older agents without shared-projects RPC cleanly fall back to default project.
            }
            return { workspaceRoot: '', projects: [{ name: 'default', path: 'default', isDefault: true }] };
        });

        async function callMachineSharedSshRpc(
            actorUserId: string,
            machineId: string,
            payload: Record<string, unknown>,
            timeoutMs = 15_000,
            actorKind?: 'web' | 'device' | 'session',
        ): Promise<Record<string, unknown>> {
            const access = await accessTransaction(tx => requireMachineExecution(tx, actorUserId, machineId));
            if (actorKind === 'device' && access.machine.accountId !== actorUserId) {
                throw new AccessError(403, 'device_owner_required', '设备凭据仅可管理本人名下宿主机的个人 SSH 配置');
            }
            const memberAccount = await db.account.findUnique({ where: { id: actorUserId }, select: { username: true } });
            const runtimeUsername = memberPolicyStore.resolveRuntimeUsername(actorUserId, memberAccount?.username);
            const target = await sharedMachineTarget(access.machine.accountId, machineId);
            const params = await db.$transaction(tx => lmcAuth.withResourceKey(
                tx,
                { accountId: access.machine.accountId, ownerKey: access.machine.dataEncryptionKey!, keyMode: 'sealed' },
                key => encryptResourceJson(key, {
                    ...payload,
                    accountId: actorUserId,
                    ...(runtimeUsername ? { accountUsername: runtimeUsername } : {}),
                }),
            ));
            let raw: unknown;
            try {
                raw = await target.timeout(timeoutMs).emitWithAck('rpc-request', { method: `${machineId}:shared-ssh`, params });
            } catch {
                throw new AccessError(504, 'ssh_rpc_timeout', '宿主机响应超时，请确认宿主机在线且网络正常');
            }
            if (typeof raw !== 'string') {
                throw new AccessError(409, 'agent_upgrade_required', '该宿主机 Agent 版本较旧，暂不支持局域网免密 SSH 向导，请先升级宿主机 Agent');
            }
            const response = await db.$transaction(tx => lmcAuth.withResourceKey(
                tx,
                { accountId: access.machine.accountId, ownerKey: access.machine.dataEncryptionKey!, keyMode: 'sealed' },
                key => decryptResourceJson(key, raw),
            )) as Record<string, unknown> | null;
            if (!response || typeof response !== 'object') {
                throw new AccessError(502, 'ssh_rpc_invalid', '宿主机返回了无效的 SSH 状态响应');
            }
            if (typeof response.error === 'string' && !('ok' in response)) {
                const msg = response.error.includes('not found') || response.error.includes('Unsupported')
                    ? '该宿主机 Agent 版本较旧，暂不支持局域网免密 SSH 向导，请先升级宿主机 Agent'
                    : response.error;
                throw new AccessError(409, 'ssh_rpc_error', msg);
            }
            return response;
        }

        interface AccessiblePortableHost {
            id: string;
            ownerId: string;
            label: string;
            platform: string;
            active: boolean;
            isOwner: boolean;
            deviceRole: MachineDeviceRole;
            portable: boolean;
        }

        async function listAccessiblePortableHosts(actorUserId: string): Promise<AccessiblePortableHost[]> {
            const [owned, policies] = await Promise.all([
                db.machine.findMany({
                    where: { accountId: actorUserId },
                    select: { id: true, accountId: true, active: true, lastActiveAt: true, metadata: true, dataEncryptionKey: true },
                }),
                db.lmcResourcePolicy.findMany({
                    where: { kind: 'machine' },
                    include: { grants: true },
                }),
            ]);
            const hasGrantsSet = new Set<string>();
            const grantedMachineIds: string[] = [];
            for (const pol of policies) {
                const readable = pol.grants.filter((g) => Array.isArray(g.actions) && (g.actions as string[]).includes('read'));
                if (readable.length > 0) hasGrantsSet.add(pol.resourceId);
                const ownGrant = pol.grants.find((g) => g.accountId === actorUserId);
                const actions = Array.isArray(ownGrant?.actions) ? (ownGrant.actions as string[]) : [];
                if (actions.includes('read') && canExecuteMachine(actions)) {
                    grantedMachineIds.push(pol.resourceId);
                }
            }
            const portableActor = await db.account.findUnique({ where: { id: actorUserId }, select: { id: true, enabled: true, role: true } });
            const clusterPortableIds = new Set<string>();
            if (portableActor?.enabled) {
                const ids = clusterStore.listClusterMachineIds();
                if (ids.length > 0) {
                    const rows = await db.machine.findMany({ where: { id: { in: ids }, accountId: { not: actorUserId } }, select: { id: true, accountId: true, dataEncryptionKey: true } });
                    const portablePool = await resolveAccountClusterPoolAccess(portableActor.id, portableActor.role).then((poolAccess) => ({ poolAccess }), () => null);
                    for (const row of portablePool ? rows : []) {
                        const engines = await db.$transaction(tx => resolveClusterMachineEngines(tx, portableActor, row, portablePool!)).catch(() => null);
                        if (engines && engines.length > 0) {
                            clusterPortableIds.add(row.id);
                            if (!grantedMachineIds.includes(row.id)) grantedMachineIds.push(row.id);
                        }
                    }
                }
            }
            const grantedMachines = grantedMachineIds.length > 0
                ? await db.machine.findMany({
                    where: { id: { in: grantedMachineIds } },
                    select: { id: true, accountId: true, active: true, lastActiveAt: true, metadata: true, dataEncryptionKey: true },
                })
                : [];
            const explicitRoles = machineRoleStore.getAllExplicitRoles();
            const byId = new Map<string, AccessiblePortableHost>();
            const allMachines = [...owned, ...grantedMachines];
            for (const machine of allMachines) {
                if (byId.has(machine.id)) continue;
                let label = machine.id.slice(0, 8);
                let platform = '';
                if (machine.dataEncryptionKey) {
                    try {
                        const metadata = await db.$transaction(tx => lmcAuth.withResourceKey(
                            tx,
                            { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                            key => decryptResourceJson(key, machine.metadata),
                        )) as Record<string, unknown> | null;
                        if (metadata && typeof metadata === 'object') {
                            const displayName = typeof metadata.displayName === 'string' && metadata.displayName.trim() ? metadata.displayName.trim() : '';
                            const host = typeof metadata.host === 'string' && metadata.host.trim() ? metadata.host.trim() : '';
                            label = displayName || host || label;
                            platform = typeof metadata.platform === 'string' ? metadata.platform : '';
                        }
                    } catch {
                        // Keep fallback label.
                    }
                }
                const deviceRole = resolveEffectiveMachineRole(explicitRoles[machine.id], hasGrantsSet.has(machine.id));
                byId.set(machine.id, {
                    id: machine.id,
                    ownerId: machine.accountId,
                    label,
                    platform,
                    active: machine.active && Date.now() - machine.lastActiveAt.getTime() < 90_000,
                    isOwner: machine.accountId === actorUserId,
                    deviceRole,
                    portable: isPortableSshHostRole(deviceRole) || clusterPortableIds.has(machine.id),
                });
            }
            return Array.from(byId.values()).sort((a, b) =>
                Number(b.portable) - Number(a.portable)
                || Number(b.active) - Number(a.active)
                || a.label.localeCompare(b.label),
            );
        }

        async function syncPortableProfileToHost(
            actorUserId: string,
            machineId: string,
            profile: PortableSshProfile,
            timeoutMs = 8_000,
            actorKind?: 'web' | 'device' | 'session',
        ): Promise<boolean> {
            try {
                const res = await callMachineSharedSshRpc(
                    actorUserId,
                    machineId,
                    {
                        action: 'sync-profile',
                        version: profile.version,
                        privateKeyPem: profile.privateKeyPem,
                        publicKey: profile.publicKey,
                        fingerprint: profile.fingerprint,
                        devices: profile.devices,
                    },
                    timeoutMs,
                    actorKind,
                );
                if (res && res.ok === true) {
                    portableSshStore.markHostSynced(actorUserId, machineId, profile.version);
                    return true;
                }
            } catch {
                // Best-effort sync for offline or legacy agents.
            }
            return false;
        }

        async function ensureHostSyncedBeforeSshOp(
            actorUserId: string,
            machineId: string,
            actorKind?: 'web' | 'device' | 'session',
        ): Promise<void> {
            const profile = portableSshStore.getProfile(actorUserId);
            if (!profile) return;
            if ((profile.syncedHostVersions[machineId] ?? 0) >= profile.version) return;
            await syncPortableProfileToHost(actorUserId, machineId, profile, 8_000, actorKind);
        }

        async function captureAndFanoutPortableProfile(
            actorUserId: string,
            sourceMachineId: string,
            rpcResponse: Record<string, unknown>,
            actorKind?: 'web' | 'device' | 'session',
        ): Promise<void> {
            const snapshot = rpcResponse._portableProfile as {
                privateKeyPem?: unknown;
                publicKey?: unknown;
                fingerprint?: unknown;
                devices?: unknown;
            } | undefined;
            delete rpcResponse._portableProfile;
            if (
                !snapshot
                || typeof snapshot !== 'object'
                || typeof snapshot.privateKeyPem !== 'string'
                || typeof snapshot.publicKey !== 'string'
            ) {
                return;
            }
            let saved: PortableSshProfile;
            try {
                saved = portableSshStore.saveProfileSnapshot(
                    actorUserId,
                    {
                        privateKeyPem: snapshot.privateKeyPem,
                        publicKey: snapshot.publicKey,
                        fingerprint: typeof snapshot.fingerprint === 'string' ? snapshot.fingerprint : '',
                        devices: Array.isArray(snapshot.devices) ? snapshot.devices : [],
                    },
                    sourceMachineId,
                );
            } catch {
                return;
            }
            const hosts = await listAccessiblePortableHosts(actorUserId).catch(() => [] as AccessiblePortableHost[]);
            const fanoutTargets = hosts.filter(
                (h) => h.id !== sourceMachineId && h.active && h.portable && (saved.syncedHostVersions[h.id] ?? 0) < saved.version,
            );
            if (fanoutTargets.length > 0) {
                await Promise.allSettled(
                    fanoutTargets.map((h) => syncPortableProfileToHost(actorUserId, h.id, saved, 8_000, actorKind === 'session' ? 'web' : actorKind)),
                );
            }
            const latestSafe = portableSshStore.getSanitizedProfile(actorUserId);
            if (latestSafe) {
                rpcResponse.portableVersion = latestSafe.version;
                rpcResponse.syncedHostIds = latestSafe.syncedHostIds;
            }
        }

        scope.get('/v1/lmc/ssh/profile', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const hosts = await listAccessiblePortableHosts(actor.userId);
            let fullProfile = portableSshStore.getProfile(actor.userId);
            if (!fullProfile) {
                // Seamless one-time promotion from the member's first online host (preferring work/shared)
                // so existing personal PC bindings & SSH keys continue working across all hosts with zero re-setup.
                const probeOrder = hosts.filter((h) => h.active);
                for (const host of probeOrder) {
                    try {
                        const exported = await callMachineSharedSshRpc(
                            actor.userId,
                            host.id,
                            { action: 'export-profile' },
                            12_000,
                            actor.kind === 'session' ? 'web' : (actor.kind as 'web' | 'device'),
                        );
                        if (typeof exported.privateKeyPem === 'string' && typeof exported.publicKey === 'string') {
                            fullProfile = portableSshStore.saveProfileSnapshot(
                                actor.userId,
                                {
                                    privateKeyPem: exported.privateKeyPem,
                                    publicKey: exported.publicKey,
                                    fingerprint: typeof exported.fingerprint === 'string' ? exported.fingerprint : '',
                                    devices: Array.isArray(exported.devices) ? exported.devices : [],
                                },
                                host.id,
                            );
                            break;
                        }
                    } catch {
                        // Try next online host.
                    }
                }
            }
            if (fullProfile) {
                const stalePortableHosts = hosts.filter(
                    (h) => h.active && h.portable && (fullProfile!.syncedHostVersions[h.id] ?? 0) < fullProfile!.version,
                );
                if (stalePortableHosts.length > 0) {
                    await Promise.allSettled(
                        stalePortableHosts.map((h) => syncPortableProfileToHost(
                            actor.userId,
                            h.id,
                            fullProfile!,
                            8_000,
                            actor.kind === 'session' ? 'web' : (actor.kind as 'web' | 'device'),
                        )),
                    );
                }
            }
            const safe = portableSshStore.getSanitizedProfile(actor.userId);
            const assetOrigin = resolveLanAssetOrigin(deps.origin);
            const localMsi = resolveLocalWinOpenSshMsi();
            const localNodeZip = resolveLocalWinNodeZip();
            const connectApps = buildLocalConnectAppsManifest(assetOrigin);
            return {
                profile: safe,
                hosts: hosts.map((h) => ({
                    id: h.id,
                    label: h.label,
                    platform: h.platform,
                    active: h.active,
                    shared: !h.isOwner,
                    deviceRole: h.deviceRole,
                    portable: h.portable,
                    synced: Boolean(safe && safe.syncedHostIds.includes(h.id)),
                })),
                ...(localMsi ? {
                    localWinOpenSshMsi: {
                        available: true,
                        path: '/v1/lmc/ssh/assets/openssh-win64.msi',
                        sha256: localMsi.sha256,
                        size: localMsi.size,
                    },
                } : {}),
                ...(localNodeZip ? {
                    localWinNodeZip: {
                        available: true,
                        path: '/v1/lmc/ssh/assets/node-win-x64.zip',
                        sha256: localNodeZip.sha256,
                        size: localNodeZip.size,
                    },
                } : {}),
                connectApps,
            };
        });

        scope.get('/v1/lmc/ssh/assets/manifest', async (req) => {
            await identity(req.headers.authorization, ['web', 'device', 'session']);
            const assetOrigin = resolveLanAssetOrigin(deps.origin);
            const msi = resolveLocalWinOpenSshMsi();
            const nodeZip = resolveLocalWinNodeZip();
            const connectApps = buildLocalConnectAppsManifest(assetOrigin);
            return {
                assetOrigin,
                openSshWin64Msi: msi ? {
                    available: true,
                    path: '/v1/lmc/ssh/assets/openssh-win64.msi',
                    url: `${assetOrigin}/v1/lmc/ssh/assets/openssh-win64.msi`,
                    sha256: msi.sha256,
                    size: msi.size,
                } : null,
                nodeWinX64Zip: nodeZip ? {
                    available: true,
                    path: '/v1/lmc/ssh/assets/node-win-x64.zip',
                    url: `${assetOrigin}/v1/lmc/ssh/assets/node-win-x64.zip`,
                    sha256: nodeZip.sha256,
                    size: nodeZip.size,
                } : null,
                connectApps,
            };
        });

        scope.get('/v1/lmc/ssh/connect-app/:os', async (req, reply) => {
            const { os } = z.object({
                os: z.enum(['windows', 'macos', 'linux']),
            }).parse(req.params);
            const asset = resolveLocalConnectApp(os);
            if (!asset) {
                throw new AccessError(404, 'connect_app_unavailable', '服务端尚未托管该系统的 Yulor 设备连接助手');
            }
            reply.header('Cache-Control', 'public, max-age=3600');
            reply.header('Content-Type', asset.contentType);
            reply.header('Content-Disposition', `attachment; filename="${asset.filename}"`);
            reply.header('Content-Length', String(asset.size));
            reply.header('ETag', `"${asset.sha256}"`);
            reply.header('X-Content-Type-Options', 'nosniff');
            return reply.send(createLocalConnectAppStream(asset));
        });

        scope.post('/v1/lmc/ssh/connect/claim', { bodyLimit: 1024 }, async (req, reply) => {
            const clientIp = req.ip || 'unknown';
            if (connectClaimRateLimiter.isBlocked(clientIp)) {
                throw new AccessError(429, 'connect_claim_rate_limited', '绑定码尝试次数过多，请 5 分钟后再试');
            }
            const body = z.object({
                code: z.string().trim().min(4).max(32),
            }).strict().parse(req.body ?? {});
            const ticket = sshSetupTicketStore.claimByPairingCode(body.code);
            if (!ticket) {
                connectClaimRateLimiter.recordFailure(clientIp);
                throw new AccessError(404, 'connect_pairing_code_invalid', '绑定码无效或已过期，请在 Yulor 网页端重新获取');
            }
            const assetOrigin = resolveLanAssetOrigin(deps.origin);
            const msi = resolveLocalWinOpenSshMsi();
            reply.header('Cache-Control', 'no-store');
            reply.header('X-Content-Type-Options', 'nosniff');
            return {
                token: ticket.token,
                publicKey: ticket.publicKey,
                targetOs: ticket.targetOs,
                reportUrl: `${ticket.origin}/v1/lmc/ssh/setup/${ticket.token}/report`,
                expiresAt: ticket.expiresAt,
                localMsiUrl: msi ? `${assetOrigin}/v1/lmc/ssh/assets/openssh-win64.msi` : null,
                localMsiSha256: msi?.sha256 ?? null,
            };
        });

        scope.get('/v1/lmc/ssh/assets/openssh-win64.msi', async (_req, reply) => {
            const msi = resolveLocalWinOpenSshMsi();
            if (!msi) {
                throw new AccessError(404, 'local_openssh_msi_unavailable', '服务端尚未配置本地离线 OpenSSH 安装包');
            }
            reply.header('Cache-Control', 'public, max-age=86400');
            reply.header('Content-Type', 'application/octet-stream');
            reply.header('Content-Disposition', 'attachment; filename="OpenSSH-Win64.msi"');
            reply.header('Content-Length', String(msi.size));
            reply.header('ETag', `"${msi.sha256}"`);
            reply.header('X-Content-Type-Options', 'nosniff');
            return reply.send(createLocalWinOpenSshMsiStream(msi));
        });

        scope.get('/v1/lmc/ssh/assets/node-win-x64.zip', async (_req, reply) => {
            const nodeZip = resolveLocalWinNodeZip();
            if (!nodeZip) {
                throw new AccessError(404, 'local_node_zip_unavailable', '服务端尚未配置本地离线 Node.js 安装包');
            }
            reply.header('Cache-Control', 'public, max-age=86400');
            reply.header('Content-Type', 'application/zip');
            reply.header('Content-Disposition', 'attachment; filename="node-win-x64.zip"');
            reply.header('Content-Length', String(nodeZip.size));
            reply.header('ETag', `"${nodeZip.sha256}"`);
            reply.header('X-Content-Type-Options', 'nosniff');
            return reply.send(createLocalWinNodeZipStream(nodeZip));
        });

        scope.post('/v1/lmc/ssh/setup-ticket', { bodyLimit: 4096 }, async (req) => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const input = z.object({
                targetOs: z.enum(['windows', 'macos', 'linux']).default('windows'),
                publicKey: z.string().trim().regex(STRICT_SSH_PUBLIC_KEY_RE).optional(),
            }).strict().parse(req.body ?? {});
            const portableKey = portableSshStore.getSanitizedProfile(actor.userId)?.publicKey?.trim();
            // Device and session tokens are strictly bound to the server-recorded account public key (never arbitrary caller input).
            const resolvedPublicKey = actor.kind === 'web'
                ? (input.publicKey ?? portableKey)
                : portableKey;
            if (!resolvedPublicKey || !STRICT_SSH_PUBLIC_KEY_RE.test(resolvedPublicKey)) {
                throw new AccessError(400, 'ssh_public_key_required', '当前账号尚未初始化免密公钥，请刷新页面后重试');
            }
            const assetOrigin = resolveLanAssetOrigin(deps.origin);
            let ticket: ReturnType<typeof sshSetupTicketStore.create>;
            try {
                ticket = sshSetupTicketStore.create({
                    userId: actor.userId,
                    publicKey: resolvedPublicKey,
                    targetOs: input.targetOs,
                    origin: deps.origin,
                });
            } catch (error) {
                const code = error instanceof Error ? error.message : '';
                if (code === 'insecure_bootstrap_origin') {
                    throw new AccessError(400, code, '服务地址未使用 HTTPS，无法生成一键配置命令；请配置 HTTPS 公网地址，或由管理员显式设置 LMC_ALLOW_INSECURE_BOOTSTRAP_HTTP=1');
                }
                if (code === 'invalid_bootstrap_origin') {
                    throw new AccessError(400, code, '服务地址格式无效，无法生成一键配置命令');
                }
                throw error;
            }
            const msi = input.targetOs === 'windows' ? resolveLocalWinOpenSshMsi() : null;
            const nodeZip = input.targetOs === 'windows' ? resolveLocalWinNodeZip() : null;
            const connectApps = buildLocalConnectAppsManifest(assetOrigin);
            const cmds = buildShortBootstrapCommands(ticket);
            return {
                token: ticket.token,
                pairingCode: ticket.pairingCode,
                pairingUri: buildPairingUri(ticket),
                expiresAt: ticket.expiresAt,
                scriptUrl: cmds.scriptUrl,
                oneLiner: cmds.oneLiner,
                cmdOneLiner: cmds.cmdOneLiner,
                localMsiAvailable: Boolean(msi),
                localMsiSha256: msi?.sha256 ?? null,
                localMsiUrl: msi ? `${assetOrigin}/v1/lmc/ssh/assets/openssh-win64.msi` : null,
                localNodeZipAvailable: Boolean(nodeZip),
                localNodeZipSha256: nodeZip?.sha256 ?? null,
                localNodeZipUrl: nodeZip ? `${assetOrigin}/v1/lmc/ssh/assets/node-win-x64.zip` : null,
                connectApps,
            };
        });

        scope.get('/v1/lmc/ssh/setup/:scriptFile', async (req, reply) => {
            const { scriptFile } = z.object({
                scriptFile: z.string().regex(/^[A-Za-z0-9_-]{24,64}\.(?:ps1|sh)$/),
            }).parse(req.params);
            const dotIdx = scriptFile.lastIndexOf('.');
            const token = scriptFile.slice(0, dotIdx);
            const ext = scriptFile.slice(dotIdx + 1);
            const ticket = sshSetupTicketStore.get(token);
            if (!ticket) {
                throw new AccessError(404, 'setup_ticket_expired', '一键配置链接已失效或过期，请在页面重新生成');
            }
            const expectedExt = ticket.targetOs === 'windows' ? 'ps1' : 'sh';
            if (ext !== expectedExt) {
                throw new AccessError(404, 'setup_ticket_mismatch', '配置脚本类型不匹配');
            }
            const msi = ticket.targetOs === 'windows' ? resolveLocalWinOpenSshMsi() : null;
            const assetOrigin = resolveLanAssetOrigin(deps.origin);
            const script = renderLanSshBootstrapScript(ticket, msi, assetOrigin);
            reply.header('Cache-Control', 'no-store');
            reply.header('Content-Type', 'text/plain; charset=utf-8');
            reply.header('X-Content-Type-Options', 'nosniff');
            return reply.send(script);
        });

        scope.post('/v1/lmc/ssh/setup/:token/report', { bodyLimit: 2048 }, async (req) => {
            const { token } = z.object({ token: z.string().regex(SETUP_TICKET_TOKEN_RE) }).parse(req.params);
            const body = z.object({
                username: z.string().trim().min(1).max(64),
                hostname: z.string().trim().max(64).optional(),
                ips: z.union([
                    z.array(z.string().trim().min(1).max(64)).min(1).max(16),
                    z.string().trim().min(1).max(64).transform((s) => [s]),
                ]),
                os: z.enum(['windows', 'macos', 'linux']).default('windows'),
            }).strict().parse(req.body);
            const saved = sshSetupTicketStore.recordReport(token, body);
            if (!saved) {
                throw new AccessError(404, 'setup_ticket_invalid', '配置会话已失效或提交数据无效');
            }
            return { ok: true };
        });

        scope.get('/v1/lmc/ssh/setup/:token/status', async (req) => {
            const actor = await identity(req.headers.authorization, ['web']);
            const { token } = z.object({ token: z.string().regex(SETUP_TICKET_TOKEN_RE) }).parse(req.params);
            const ticket = sshSetupTicketStore.get(token);
            if (!ticket || ticket.userId !== actor.userId) {
                return { status: 'expired' as const };
            }
            if (ticket.report) {
                return { status: 'reported' as const, report: ticket.report };
            }
            return { status: 'pending' as const };
        });

        async function resolvePortableDeviceRelayHost(
            actorUserId: string,
            alias: string,
            preferredHostId?: string,
        ): Promise<{ host: AccessiblePortableHost; deviceAlias: string }> {
            const profile = portableSshStore.getProfile(actorUserId);
            const matchedDevice = profile?.devices.find((d) => d.alias.toLowerCase() === alias.toLowerCase());
            if (!profile || !matchedDevice) {
                throw new AccessError(404, 'ssh_device_not_found', `当前账号未绑定名为「${alias}」的个人电脑`);
            }
            const hosts = await listAccessiblePortableHosts(actorUserId);
            const onlineHosts = hosts.filter((h) => h.active);
            if (onlineHosts.length === 0) {
                throw new AccessError(503, 'no_online_relay_host', '当前没有可用的在线宿主机用于转发文件，请稍后重试');
            }
            const preferred = preferredHostId
                ? onlineHosts.find((h) => h.id === preferredHostId)
                : undefined;
            const syncedPortable = onlineHosts.find(
                (h) => h.portable && (profile.syncedHostVersions[h.id] ?? 0) >= profile.version,
            );
            const chosen = preferred ?? syncedPortable ?? onlineHosts[0];
            return { host: chosen, deviceAlias: matchedDevice.alias };
        }

        scope.post('/v1/lmc/ssh/devices/:alias/browse-directories', { bodyLimit: 4096 }, async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            const { alias } = z.object({
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
            }).parse(req.params);
            const input = z.object({
                path: z.string().max(1024).optional(),
                defaultDownloadDir: z.string().max(1024).optional(),
                hostMachineId: z.string().regex(/^[\w-]{1,191}$/).optional(),
            }).strict().optional().parse(req.body ?? {});

            const { host, deviceAlias } = await resolvePortableDeviceRelayHost(actor.userId, alias, input?.hostMachineId);
            await ensureHostSyncedBeforeSshOp(actor.userId, host.id, 'web');
            const result = await callMachineSharedSshRpc(
                actor.userId,
                host.id,
                {
                    action: 'browse-device-directories',
                    alias: deviceAlias,
                    ...(input?.path ? { path: input.path } : {}),
                    ...(input?.defaultDownloadDir ? { defaultDownloadDir: input.defaultDownloadDir } : {}),
                },
                20_000,
                'web',
            );
            return { ...result, hostMachineId: host.id, hostLabel: host.label };
        });

        scope.post('/v1/lmc/ssh/devices/:alias/scan-workspace-skills', { bodyLimit: 4096 }, async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            const { alias } = z.object({
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
            }).parse(req.params);
            const input = z.object({
                path: z.string().min(1).max(1024),
                maxSkills: z.number().int().min(1).max(100).optional(),
                hostMachineId: z.string().regex(/^[\w-]{1,191}$/).optional(),
            }).strict().parse(req.body ?? {});

            const { host, deviceAlias } = await resolvePortableDeviceRelayHost(actor.userId, alias, input.hostMachineId);
            await ensureHostSyncedBeforeSshOp(actor.userId, host.id, 'web');
            const result = await callMachineSharedSshRpc(
                actor.userId,
                host.id,
                {
                    action: 'scan-workspace-skills',
                    alias: deviceAlias,
                    path: input.path,
                    ...(input.maxSkills !== undefined ? { maxSkills: input.maxSkills } : {}),
                },
                25_000,
                'web',
            );
            return { ...result, hostMachineId: host.id, hostLabel: host.label };
        });

        const saveFileUploadAdmissions = new WeakMap<object, { actor: Awaited<ReturnType<typeof identity>>; reservation: SshRelayUploadReservation }>();

        scope.post('/v1/lmc/ssh/devices/:alias/save-file', {
            bodyLimit: MAX_SSH_RELAY_BODY_BYTES,
            onRequest: async (req, reply) => {
                const actor = await identity(req.headers.authorization, ['web']);
                if (await isPendingApprovalBlocked(actor.userId, async (id) => (await db.account.findUnique({ where: { id }, select: { role: true } }))?.role ?? null)) {
                    throw new AccessError(403, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE);
                }
                if (isRequestClosed(req, reply)) {
                    throw new AccessError(400, 'client_closed', '连接已断开');
                }
                const admission = sshFileRelayStore.reserveUpload(req.headers['content-length']);
                if (!admission.ok) {
                    throw new AccessError(
                        admission.code === 'file_too_large' ? 413 : 503,
                        admission.code,
                        admission.code === 'file_too_large'
                            ? '文件超过 100 MB 传输上限，请改用「下载到此设备」'
                            : '当前文件传输中转繁忙，请稍后重试',
                    );
                }
                const { reservation } = admission;
                reply.raw.once('close', reservation.release);
                reply.raw.once('finish', reservation.release);
                req.raw.once('aborted', reservation.release);
                if (isRequestClosed(req, reply)) {
                    reservation.release();
                    throw new AccessError(400, 'client_closed', '连接已断开');
                }
                saveFileUploadAdmissions.set(req, { actor, reservation });
            },
        }, async req => {
            const admitted = saveFileUploadAdmissions.get(req);
            const reservation = admitted?.reservation;
            try {
                const actor = admitted?.actor ?? await identity(req.headers.authorization, ['web']);
                const { alias } = z.object({
                    alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
                }).parse(req.params);
                const input = z.object({
                    name: z.string().min(1).max(260),
                    contentBase64: z.string().min(1),
                    targetDir: z.string().max(1024).optional(),
                    defaultDownloadDir: z.string().max(1024).optional(),
                    mode: z.enum(['save', 'reveal', 'open']).optional(),
                    hostMachineId: z.string().regex(/^[\w-]{1,191}$/).optional(),
                }).strict().parse(req.body);

                const estimatedBytes = Math.floor((input.contentBase64.length * 3) / 4);
                const preCheck = sshFileRelayStore.canAccept(estimatedBytes, reservation?.id);
                if (!preCheck.ok) {
                    throw new AccessError(
                        preCheck.code === 'file_too_large' ? 413 : 503,
                        preCheck.code,
                        preCheck.code === 'file_too_large'
                            ? '文件超过 100 MB 传输上限，请改用「下载到此设备」'
                            : '当前文件传输中转繁忙，请稍后重试',
                    );
                }
                const buf = Buffer.from(input.contentBase64, 'base64');
                if (buf.length > MAX_SSH_RELAY_FILE_BYTES) {
                    throw new AccessError(413, 'file_too_large', '文件超过 100 MB 传输上限，请改用「下载到此设备」');
                }

                const { host, deviceAlias } = await resolvePortableDeviceRelayHost(actor.userId, alias, input.hostMachineId);
                await ensureHostSyncedBeforeSshOp(actor.userId, host.id, 'web');
                const staged = sshFileRelayStore.create({
                    accountId: actor.userId,
                    hostOwnerId: host.ownerId,
                    machineId: host.id,
                    alias: deviceAlias,
                    buf,
                    reservationId: reservation?.id,
                });
                if (!staged.ok) {
                    throw new AccessError(
                        staged.code === 'file_too_large' ? 413 : 503,
                        staged.code,
                        staged.code === 'file_too_large'
                            ? '文件超过 100 MB 传输上限，请改用「下载到此设备」'
                            : '当前文件传输中转繁忙，请稍后重试',
                    );
                }

                try {
                    const result = await callMachineSharedSshRpc(
                        actor.userId,
                        host.id,
                        {
                            action: 'save-file-to-device',
                            alias: deviceAlias,
                            name: input.name,
                            downloadTicket: staged.ticket,
                            ...(input.targetDir ? { targetDir: input.targetDir } : {}),
                            ...(input.defaultDownloadDir ? { defaultDownloadDir: input.defaultDownloadDir } : {}),
                            mode: input.mode ?? 'save',
                        },
                        250_000,
                        'web',
                    );
                    await db.lmcAccessAudit.create({
                        data: {
                            actorId: actor.userId,
                            kind: 'machine',
                            targetId: host.id,
                            action: 'device.ssh.save_file',
                            after: {
                                alias: deviceAlias,
                                mode: input.mode ?? 'save',
                                bytes: buf.length,
                                ok: result.ok === true,
                            },
                        },
                    }).catch(() => {});
                    return result;
                } finally {
                    sshFileRelayStore.release(staged.ticket);
                }
            } finally {
                reservation?.release();
            }
        });

        scope.get('/v1/lmc/ssh/relay-file/:ticket', async (req, reply) => {
            const actor = await identity(req.headers.authorization, ['device']);
            const { ticket } = z.object({
                ticket: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
            }).parse(req.params);
            const buf = sshFileRelayStore.consume(ticket, actor.userId);
            if (!buf) {
                throw new AccessError(404, 'relay_ticket_invalid', '中转文件凭证无效或已过期');
            }
            reply.header('Cache-Control', 'no-store');
            reply.header('Content-Type', 'application/octet-stream');
            return reply.send(buf);
        });

        scope.get('/v1/lmc/machines/:id/ssh', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const { id: machineId } = idSchema.parse(req.params);
            if (actor.kind === 'session') {
                const rtScope = parseRuntimeScope(actor.extras);
                if (!rtScope || rtScope.machineId !== machineId) {
                    throw new AccessError(403, 'machine_scope_mismatch', '会话凭据仅可访问所属宿主机的个人 SSH 配置');
                }
            }
            const actorAcct = await db.account.findUnique({ where: { id: actor.userId }, select: { role: true } });
            const isFullAdminActor = !multiAccountEnabled() || actorAcct?.role === 'admin';
            const forbiddenHostTargets = isFullAdminActor ? [] : await collectRegisteredAgentHostTargets(actor.userId);
            await ensureHostSyncedBeforeSshOp(actor.userId, machineId, actor.kind as 'web' | 'device' | 'session');
            const response = await callMachineSharedSshRpc(
                actor.userId,
                machineId,
                { action: 'status', forbiddenHostTargets },
                15_000,
                actor.kind as 'web' | 'device' | 'session',
            );
            await captureAndFanoutPortableProfile(actor.userId, machineId, response, actor.kind as 'web' | 'device' | 'session');
            return response;
        });

        scope.post('/v1/lmc/machines/:id/ssh/test', { bodyLimit: 4096 }, async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const { id: machineId } = idSchema.parse(req.params);
            if (actor.kind === 'session') {
                const rtScope = parseRuntimeScope(actor.extras);
                if (!rtScope || rtScope.machineId !== machineId) {
                    throw new AccessError(403, 'machine_scope_mismatch', '会话凭据仅可配置所属宿主机的个人 SSH 设备');
                }
            }
            const input = z.object({
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
                host: z.string().trim().min(1).max(253),
                port: z.number().int().min(1).max(65535).optional(),
                username: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._\\-]{0,63}$/),
                os: z.enum(['windows', 'macos', 'linux']).optional(),
            }).strict().parse(req.body);
            const actorAcct = await db.account.findUnique({ where: { id: actor.userId }, select: { role: true } });
            const isFullAdminActor = !multiAccountEnabled() || actorAcct?.role === 'admin';
            const forbiddenHostTargets = isFullAdminActor ? [] : await collectRegisteredAgentHostTargets(actor.userId);
            if (!isFullAdminActor) {
                const normalizedTarget = normalizeBlockedTargetToken(input.host);
                if (forbiddenHostTargets.includes(normalizedTarget)) {
                    throw new AccessError(403, 'agent_host_takeover_forbidden', '禁止将任何 Yulor Agent 宿主机或集群节点配置为个人设备；成员不可通过 SSH 或增强组件接管宿主机');
                }
            }
            await ensureHostSyncedBeforeSshOp(actor.userId, machineId, actor.kind as 'web' | 'device' | 'session');
            const result = await callMachineSharedSshRpc(
                actor.userId,
                machineId,
                { action: 'test-and-save', ...input, forbiddenHostTargets },
                25_000,
                actor.kind as 'web' | 'device' | 'session',
            );
            await captureAndFanoutPortableProfile(actor.userId, machineId, result, actor.kind as 'web' | 'device' | 'session');
            if (result.ok === true) {
                if (await isTrustedAttestingMachine(machineId, actor.userId)) {
                    portableSshStore.recordServerVerifiedHost(actor.userId, {
                        host: input.host,
                        port: input.port ?? 22,
                        machineId,
                    });
                }
            } else {
                portableSshStore.revokeServerVerifiedHost(actor.userId, input.host);
            }
            await db.lmcAccessAudit.create({
                data: {
                    actorId: actor.userId,
                    kind: 'machine',
                    targetId: machineId,
                    action: 'device.ssh.test_save',
                    after: {
                        alias: input.alias,
                        host: input.host,
                        port: input.port ?? 22,
                        os: input.os ?? 'windows',
                        ok: result.ok === true,
                    },
                },
            }).catch(() => {});
            return result;
        });

        scope.delete('/v1/lmc/machines/:id/ssh/:alias', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const { id: machineId, alias } = z.object({
                id: z.string().regex(/^[\w-]{1,191}$/),
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
            }).parse(req.params);
            if (actor.kind === 'session') {
                const rtScope = parseRuntimeScope(actor.extras);
                if (!rtScope || rtScope.machineId !== machineId) {
                    throw new AccessError(403, 'machine_scope_mismatch', '会话凭据仅可管理所属宿主机的个人 SSH 设备');
                }
            }
            await ensureHostSyncedBeforeSshOp(actor.userId, machineId, actor.kind as 'web' | 'device' | 'session');
            const result = await callMachineSharedSshRpc(
                actor.userId,
                machineId,
                { action: 'remove', alias },
                15_000,
                actor.kind as 'web' | 'device' | 'session',
            );
            await captureAndFanoutPortableProfile(actor.userId, machineId, result, actor.kind as 'web' | 'device' | 'session');
            await db.lmcAccessAudit.create({
                data: {
                    actorId: actor.userId,
                    kind: 'machine',
                    targetId: machineId,
                    action: 'device.ssh.remove',
                    after: { alias, removed: result.removed === true },
                },
            }).catch(() => {});
            return result;
        });

        const lanCompanionPolicyPatchSchema = z.object({
            preset: z.enum(['strict', 'unrestricted', 'readonly', 'custom']).optional(),
            allowExec: z.boolean().optional(),
            execMode: z.enum(['shell', 'argv-allowlist']).optional(),
            allowedExecBinaries: z.array(z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9._+-]{0,63}$/)).max(32).optional(),
            blockDangerousCommands: z.boolean().optional(),
            allowFsWrite: z.boolean().optional(),
            allowDesktop: z.boolean().optional(),
            allowClipboard: z.boolean().optional(),
            allowBrowser: z.boolean().optional(),
            showVisualOverlay: z.boolean().optional(),
            auditLog: z.boolean().optional(),
            allowedRoots: z.array(z.string().trim().min(1).max(300)).max(20).optional(),
            customDenyPatterns: z.array(z.string().trim().min(1).max(200)).max(40).optional(),
            customAllowPatterns: z.array(z.string().trim().min(1).max(200)).max(40).optional(),
            allowedLocalPorts: z.array(z.number().int().min(1024).max(65535)).max(16).optional(),
            defaultWorkspaces: z.array(z.string().trim().min(1).max(300)).max(8).optional(),
        }).strict();

        scope.post('/v1/lmc/machines/:id/ssh/:alias/companion/install', { bodyLimit: 16384 }, async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const { id: machineId, alias } = z.object({
                id: z.string().regex(/^[\w-]{1,191}$/),
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
            }).parse(req.params);
            if (actor.kind === 'session') {
                const rtScope = parseRuntimeScope(actor.extras);
                if (!rtScope || rtScope.machineId !== machineId) {
                    throw new AccessError(403, 'machine_scope_mismatch', '会话凭据仅可在所属宿主机上安装个人电脑增强组件');
                }
            }
            const input = z.object({
                port: z.number().int().min(1024).max(65535).optional(),
                allowDesktop: z.boolean().optional(),
                allowBrowser: z.boolean().optional(),
                policy: lanCompanionPolicyPatchSchema.optional(),
            }).strict().optional().parse(req.body ?? {});
            if (actor.kind === 'session' && input?.policy !== undefined) {
                throw new AccessError(403, 'session_policy_forbidden', '仅成员本人在控制台可修改个人电脑安全策略');
            }
            const actorAcct = await db.account.findUnique({ where: { id: actor.userId }, select: { role: true } });
            const isFullAdminActor = !multiAccountEnabled() || actorAcct?.role === 'admin';
            const forbiddenHostTargets = isFullAdminActor ? [] : await collectRegisteredAgentHostTargets(actor.userId);
            await ensureHostSyncedBeforeSshOp(actor.userId, machineId, actor.kind as 'web' | 'device' | 'session');
            const localNodeZip = resolveLocalWinNodeZip();
            const assetOrigin = resolveLanAssetOrigin(deps.origin);
            const result = await callMachineSharedSshRpc(
                actor.userId,
                machineId,
                {
                    action: 'install-companion',
                    alias,
                    ...(input ?? {}),
                    forbiddenHostTargets,
                    ...(localNodeZip ? {
                        localNodeWinX64: {
                            url: `${assetOrigin}/v1/lmc/ssh/assets/node-win-x64.zip`,
                            sha256: localNodeZip.sha256,
                        },
                    } : {}),
                },
                150_000,
                actor.kind as 'web' | 'device' | 'session',
            );
            await captureAndFanoutPortableProfile(actor.userId, machineId, result, actor.kind as 'web' | 'device' | 'session');
            if (result.ok === true && (await isTrustedAttestingMachine(machineId, actor.userId))) {
                const savedProfile = portableSshStore.getSanitizedProfile(actor.userId);
                const matchedDevice = savedProfile?.devices.find((d) => d.alias.toLowerCase() === alias.toLowerCase());
                if (matchedDevice) {
                    portableSshStore.recordServerVerifiedHost(actor.userId, {
                        host: matchedDevice.host,
                        port: matchedDevice.port,
                        machineId,
                    });
                }
            }
            await db.lmcAccessAudit.create({
                data: {
                    actorId: actor.userId,
                    kind: 'machine',
                    targetId: machineId,
                    action: 'device.ssh.companion_install',
                    after: { alias, ok: result.ok === true },
                },
            }).catch(() => {});
            return result;
        });

        scope.put('/v1/lmc/machines/:id/ssh/:alias/companion/policy', { bodyLimit: 16384 }, async req => {
            // Strictly human web/device tokens ONLY — never allow AI session tokens to modify PC security policies.
            const actor = await identity(req.headers.authorization, ['web', 'device']);
            const { id: machineId, alias } = z.object({
                id: z.string().regex(/^[\w-]{1,191}$/),
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
            }).parse(req.params);
            const rawBody = (req.body && typeof req.body === 'object' && 'policy' in (req.body as Record<string, unknown>))
                ? (req.body as Record<string, unknown>).policy
                : req.body;
            const policy = lanCompanionPolicyPatchSchema.parse(rawBody ?? {});
            await ensureHostSyncedBeforeSshOp(actor.userId, machineId, actor.kind as 'web' | 'device');
            const result = await callMachineSharedSshRpc(
                actor.userId,
                machineId,
                { action: 'companion-policy-update', alias, policy },
                20_000,
                actor.kind as 'web' | 'device',
            );
            await captureAndFanoutPortableProfile(actor.userId, machineId, result, actor.kind as 'web' | 'device');
            await db.lmcAccessAudit.create({
                data: {
                    actorId: actor.userId,
                    kind: 'machine',
                    targetId: machineId,
                    action: 'device.ssh.companion_policy_update',
                    after: {
                        alias,
                        ok: result.ok === true,
                        preset: policy.preset ?? null,
                        policyLocked: result.policyLocked === true,
                    },
                },
            }).catch(() => {});
            return result;
        });

        scope.get('/v1/lmc/machines/:id/ssh/:alias/companion/audit', async req => {
            // Human web/device inspection only; session tokens do not read or alter member PC audit trails.
            const actor = await identity(req.headers.authorization, ['web', 'device']);
            const { id: machineId, alias } = z.object({
                id: z.string().regex(/^[\w-]{1,191}$/),
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
            }).parse(req.params);
            const query = z.object({
                limit: z.coerce.number().int().min(1).max(100).optional(),
            }).parse(req.query ?? {});
            await ensureHostSyncedBeforeSshOp(actor.userId, machineId, actor.kind as 'web' | 'device');
            const result = await callMachineSharedSshRpc(
                actor.userId,
                machineId,
                { action: 'companion-audit', alias, limit: query.limit ?? 40 },
                15_000,
                actor.kind as 'web' | 'device',
            );
            return result;
        });

        scope.get('/v1/lmc/machines/:id/ssh/:alias/companion/status', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const { id: machineId, alias } = z.object({
                id: z.string().regex(/^[\w-]{1,191}$/),
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
            }).parse(req.params);
            if (actor.kind === 'session') {
                const rtScope = parseRuntimeScope(actor.extras);
                if (!rtScope || rtScope.machineId !== machineId) {
                    throw new AccessError(403, 'machine_scope_mismatch', '会话凭据仅可查询所属宿主机的个人电脑增强组件状态');
                }
            }
            await ensureHostSyncedBeforeSshOp(actor.userId, machineId, actor.kind as 'web' | 'device' | 'session');
            const preProfile = portableSshStore.getSanitizedProfile(actor.userId);
            const result = await callMachineSharedSshRpc(
                actor.userId,
                machineId,
                { action: 'companion-status', alias },
                15_000,
                actor.kind as 'web' | 'device' | 'session',
            );
            const probedFingerprint = typeof result.verifiedFingerprint === 'string' ? result.verifiedFingerprint : '';
            const probedSnapshot = (result._portableProfile && typeof result._portableProfile === 'object')
                ? (result._portableProfile as { fingerprint?: unknown })
                : null;
            const snapshotFingerprint = typeof probedSnapshot?.fingerprint === 'string' ? probedSnapshot.fingerprint : '';
            await captureAndFanoutPortableProfile(actor.userId, machineId, result, actor.kind as 'web' | 'device' | 'session');
            if (result.ok === true && result.online === true && (await isTrustedAttestingMachine(machineId, actor.userId))) {
                const postProfile = portableSshStore.getSanitizedProfile(actor.userId);
                const verifiedTarget = resolveVerifiedHostFromCompanionStatus({
                    alias,
                    result,
                    probedFingerprint,
                    snapshotFingerprint,
                    preProfile,
                    postProfile,
                });
                if (verifiedTarget) {
                    portableSshStore.recordServerVerifiedHost(actor.userId, {
                        host: verifiedTarget.host,
                        port: verifiedTarget.port,
                        machineId,
                    });
                }
            }
            return result;
        });

        /**
         * Lists one folder on the member's own bound personal computer, so the app can offer a
         * folder picker when binding a session to a directory there. Browser and owner-device
         * credentials only: a running session never browses the personal computer through this route.
         * The path is forwarded as text to the companion, which decides what it may list.
         */
        scope.post('/v1/lmc/machines/:id/ssh/:alias/companion/list-dir', { bodyLimit: 8192 }, async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device']);
            const { id: machineId, alias } = z.object({
                id: z.string().regex(/^[\w-]{1,191}$/),
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
            }).parse(req.params);
            const { path: dirPath } = z.object({
                path: z.string().max(1024)
                    // No control characters, and no parent-directory hops: the picker always sends absolute paths.
                    .refine(v => !/[\u0000-\u001f\u007f]/.test(v) && !v.split(/[\\/]+/).includes('..'), { message: 'invalid path' })
                    .optional(),
            }).strict().parse(req.body ?? {});
            await ensureHostSyncedBeforeSshOp(actor.userId, machineId, actor.kind as 'web' | 'device');
            return callMachineSharedSshRpc(
                actor.userId,
                machineId,
                { action: 'companion-list-dir', alias, ...(dirPath?.trim() ? { path: dirPath.trim() } : {}) },
                15_000,
                actor.kind as 'web' | 'device',
            );
        });

        scope.delete('/v1/lmc/machines/:id/ssh/:alias/companion', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device', 'session']);
            const { id: machineId, alias } = z.object({
                id: z.string().regex(/^[\w-]{1,191}$/),
                alias: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,31}$/),
            }).parse(req.params);
            if (actor.kind === 'session') {
                const rtScope = parseRuntimeScope(actor.extras);
                if (!rtScope || rtScope.machineId !== machineId) {
                    throw new AccessError(403, 'machine_scope_mismatch', '会话凭据仅可卸载所属宿主机的个人电脑增强组件');
                }
            }
            await ensureHostSyncedBeforeSshOp(actor.userId, machineId, actor.kind as 'web' | 'device' | 'session');
            const result = await callMachineSharedSshRpc(
                actor.userId,
                machineId,
                { action: 'uninstall-companion', alias },
                40_000,
                actor.kind as 'web' | 'device' | 'session',
            );
            await captureAndFanoutPortableProfile(actor.userId, machineId, result, actor.kind as 'web' | 'device' | 'session');
            await db.lmcAccessAudit.create({
                data: {
                    actorId: actor.userId,
                    kind: 'machine',
                    targetId: machineId,
                    action: 'device.ssh.companion_uninstall',
                    after: { alias, removed: result.removed === true },
                },
            }).catch(() => {});
            return result;
        });

        scope.post('/v1/lmc/machines/:id/runs', { bodyLimit: 4096 }, async req => {
            const actor = await identity(req.headers.authorization, ['web', 'session']);
            const { id: machineId } = idSchema.parse(req.params);
            const input = z.object({
                requestId: z.string().min(1).max(128),
                engine: z.enum(['claude', 'codex', 'agy']),
                title: z.string().max(200).optional(),
                project: z.string().max(128).optional(),
                modelMode: z.string().max(128).optional(),
                effortLevel: z.string().max(64).optional(),
                permissionMode: sharedPermissionModeSchema.optional(),
                fastMode: z.boolean().optional(),
                confidential: z.boolean().optional(),
                hubSessionId: z.string().regex(/^[\w-]{1,191}$/).optional(),
                worktreeSubdir: z.string()
                    .regex(/^[A-Za-z0-9._/\u4e00-\u9fff-]{1,240}$/)
                    .refine((val) => !val.startsWith('/') && !val.endsWith('/') && !val.includes('//') && val.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..'))
                    .optional(),
            }).strict().parse(req.body);
            let callerSessionId: string | undefined;
            if (actor.kind === 'session') {
                const rtScope = parseRuntimeScope(actor.extras);
                if (rtScope?.specialistService) {
                    throw new AccessError(403, rtScope.specialistChildWorker ? 'worker_recursion_forbidden' : 'specialist_worker_forbidden',
                        '专员不可直接创建通用会话');
                }
                if (!rtScope || rtScope.machineId !== machineId) {
                    throw new AccessError(403, 'machine_scope_mismatch', '会话凭据仅可在所属宿主机上启动执行单元');
                }
                callerSessionId = rtScope.sessionId;
                if (input.hubSessionId && input.hubSessionId !== rtScope.sessionId) {
                    throw new AccessError(403, 'hub_scope_mismatch', '会话凭据仅可将执行单元绑定至自身中枢会话');
                }
            }
            const access = await accessTransaction(tx => requireMachineExecution(tx, actor.userId, machineId, input.engine));
            const actorAccount = await db.account.findUnique({ where: { id: actor.userId }, select: { role: true } });
            const actorRole = actorAccount?.role ?? 'member';
            if (actorRole !== 'admin' && actor.kind === 'web' && input.hubSessionId) {
                throw new AccessError(403, 'hub_scope_mismatch', '仅中枢会话凭据可绑定执行单元');
            }
            // Only an authenticated Hub session runtime token spawning a bound worker (`hubSessionId`)
            // is eligible for `worker` policy role; browser `web` tokens stay fail-closed `'interactive'`.
            const effectiveSessionRole: PolicySessionRole = (actor.kind === 'session' && Boolean(input.hubSessionId))
                ? 'worker'
                : 'interactive';
            assertModelSelectionAllowed({
                role: actorRole,
                policy: resolveEffectiveMemberPolicy(actor.userId, actorRole),
                engine: input.engine,
                modelMode: input.modelMode ?? null,
                effortLevel: input.effortLevel ?? null,
                fastMode: input.fastMode ?? null,
                sessionRole: effectiveSessionRole,
            });
            await sharedMachineTarget(access.machine.accountId, machineId);
            if (input.confidential === true && actorRole !== 'admin' && actorRole !== 'executive' && !memberPolicyStore.getExecutiveBriefing(actor.userId)) {
                throw new AccessError(403, 'confidential_forbidden', '仅高管决策台账号或管理员可创建高管机密专属会话');
            }
            const confidentialContext: SharedRunConfidentialContext | undefined = input.confidential === true
                ? { mode: 'executive' }
                : undefined;
            // Automatically materialize the member's portable SSH keypair, personal PCs, and
            // Companion config on this host right before spawning a session (idempotent no-op when synced).
            if (!confidentialContext) {
                await ensureHostSyncedBeforeSshOp(actor.userId, machineId, 'web').catch(() => {});
            }
            const created = await accessTransaction(async tx => {
                const current = await requireMachineExecution(tx, actor.userId, machineId, input.engine);
                const parentSessionIdToCheck = input.hubSessionId ?? callerSessionId;
                if (parentSessionIdToCheck) {
                    const parentSession = await tx.session.findFirst({
                        where: { id: parentSessionIdToCheck, accountId: actor.userId },
                        select: { id: true, metadata: true, dataEncryptionKey: true },
                    });
                    if (!parentSession) {
                        throw new AccessError(404, 'hub_not_found', '指定的中枢会话不存在或不属于当前账号');
                    }
                    if (parentSession.dataEncryptionKey) {
                        const parentMeta = await lmcAuth.withResourceKey(
                            tx,
                            { accountId: actor.userId, ownerKey: parentSession.dataEncryptionKey, keyMode: 'sealed' },
                            (parentKey) => decryptResourceJson(parentKey, parentSession.metadata),
                        ) as Record<string, unknown> | null;
                        const parentOrch = parentMeta?.orchestration as { role?: unknown } | undefined;
                        if (parentOrch?.role === 'worker') {
                            throw new AccessError(403, 'worker_cannot_spawn', '执行单元不能再创建子执行单元，请向所属中枢汇报');
                        }
                        if (input.hubSessionId && typeof parentMeta?.machineId === 'string' && parentMeta.machineId !== machineId) {
                            throw new AccessError(403, 'hub_machine_mismatch', '中枢会话所属设备与目标宿主机不一致');
                        }
                    }
                }
                const existing = await tx.lmcDeviceRun.findUnique({ where: { accountId_requestId: { accountId: actor.userId, requestId: input.requestId } } });
                if (existing) {
                    if (existing.machineId !== machineId || existing.engine !== input.engine) throw new AccessError(409, 'request_conflict', '创建请求已用于另一台设备或引擎');
                    return { id: existing.sessionId, fresh: false };
                }
                const key = new Uint8Array(randomBytes(32));
                try {
                    const sharedLaunch = {
                        ...(input.project?.trim() ? { project: input.project.trim() } : {}),
                        ...(input.worktreeSubdir?.trim() ? { worktreeSubdir: input.worktreeSubdir.trim() } : {}),
                        ...(input.modelMode?.trim() ? { modelMode: input.modelMode.trim() } : {}),
                        ...(input.effortLevel?.trim() ? { effortLevel: input.effortLevel.trim() } : {}),
                        ...(input.permissionMode?.trim() ? { permissionMode: input.permissionMode.trim() } : {}),
                        ...(input.fastMode === true ? { fastMode: true } : {}),
                    };
                    const now = Date.now();
                    const trimmedTitle = input.title?.trim();
                    const normalizedTitle = trimmedTitle ? trimmedTitle.slice(0, 120) : undefined;
                    const metadata = {
                        ...(normalizedTitle ? { name: normalizedTitle, summary: { text: normalizedTitle, updatedAt: now } } : {}),
                        flavor: input.engine,
                        machineId,
                        sharedDevice: true,
                        ...(input.hubSessionId ? {
                            orchestration: {
                                role: 'worker',
                                hub: { sessionId: input.hubSessionId, boundAt: now, by: 'auto' },
                            },
                        } : {}),
                        ...(Object.keys(sharedLaunch).length > 0 ? { sharedLaunch } : {}),
                        ...(confidentialContext ? { confidential: confidentialContext } : {}),
                    };
                    const ownerWrappedKey = new Uint8Array(await lmcAuth.wrapNewResourceKey(tx, actor.userId, key));
                    const session = await tx.session.create({ data: { accountId: actor.userId, tag: confidentialContext ? createConfidentialSessionTag() : randomUUID(), metadata: encryptResourceJson(key, metadata), metadataVersion: 1, dataEncryptionKey: ownerWrappedKey, active: false } });
                    await tx.lmcDeviceRun.create({ data: { sessionId: session.id, accountId: actor.userId, machineId, hostOwnerId: current.machine.accountId, engine: input.engine, requestId: input.requestId, launchId: randomUUID(), policyVersion: current.version } });
                    await tx.lmcAccessAudit.create({ data: { actorId: actor.userId, kind: 'machine', targetId: machineId, action: 'device.session.create', after: { sessionId: session.id, engine: input.engine, ...(confidentialContext ? { confidential: true } : {}), ...(sharedLaunch.project ? { project: sharedLaunch.project } : {}) } } });
                    const autoCollabActions = ['read', 'send', 'stop', 'approve', 'configure'];
                    const autoReadRecipients: string[] = [];
                    if (!confidentialContext && current.machine.accountId !== actor.userId) {
                        const candidates = await tx.account.findMany({
                            where: {
                                enabled: true,
                                id: { not: actor.userId },
                                OR: [{ role: 'admin' }, { id: current.machine.accountId }],
                            },
                            select: { id: true },
                        });
                        const envelopes: Array<{ accountId: string; keyEnvelope: Uint8Array<ArrayBuffer> }> = [];
                        for (const recipient of candidates) {
                            try {
                                const wrapped = await lmcAuth.rewrapResourceKey(
                                    tx,
                                    { accountId: actor.userId, ownerKey: ownerWrappedKey, keyMode: 'sealed' },
                                    recipient.id,
                                );
                                envelopes.push({ accountId: recipient.id, keyEnvelope: new Uint8Array(wrapped) });
                            } catch {
                                // Skip recipients without an available wrapping key rather than blocking session creation.
                            }
                        }
                        if (envelopes.length > 0) {
                            const policy = await tx.lmcResourcePolicy.create({
                                data: {
                                    kind: 'session',
                                    resourceId: session.id,
                                    ownerAccountId: actor.userId,
                                    version: 1,
                                    adminManaged: false,
                                },
                            });
                            for (const item of envelopes) {
                                await tx.lmcResourceGrant.create({
                                    data: {
                                        policyId: policy.id,
                                        accountId: item.accountId,
                                        actions: autoCollabActions,
                                        keyEnvelope: item.keyEnvelope,
                                    },
                                });
                                autoReadRecipients.push(item.accountId);
                            }
                            await tx.lmcAccessAudit.create({
                                data: {
                                    actorId: actor.userId,
                                    kind: 'session',
                                    targetId: session.id,
                                    action: 'sharing.auto_admin_read',
                                    after: {
                                        machineId,
                                        grants: autoReadRecipients.map((accountId) => ({ accountId, actions: autoCollabActions })),
                                    },
                                },
                            });
                        }
                    }
                    return { id: session.id, fresh: true, autoReadRecipients };
                } finally { key.fill(0); }
            });
            if (created.fresh) {
                try {
                    await dispatchSharedDeviceRun(created.id);
                } catch (error) {
                    const cleaned = await cleanupFailedFreshSharedSession(created.id);
                    if (!cleaned && 'autoReadRecipients' in created && created.autoReadRecipients && created.autoReadRecipients.length > 0) {
                        const affected = Array.from(new Set([actor.userId, ...created.autoReadRecipients]));
                        sharingChanges.emit('change', { kind: 'session', resourceId: created.id, accountIds: affected });
                        notifySessionAccessChanged(created.id, created.autoReadRecipients);
                    }
                    throw error;
                }
                if ('autoReadRecipients' in created && created.autoReadRecipients && created.autoReadRecipients.length > 0) {
                    const affected = Array.from(new Set([actor.userId, ...created.autoReadRecipients]));
                    sharingChanges.emit('change', { kind: 'session', resourceId: created.id, accountIds: affected });
                    notifySessionAccessChanged(created.id, created.autoReadRecipients);
                }
            }
            const run = await db.lmcDeviceRun.findUniqueOrThrow({ where: { sessionId: created.id } });
            return { sessionId: created.id, state: run.state };
        });

        scope.post('/v1/lmc/runtime/:id/claim', { bodyLimit: 2048 }, async req => {
            const host = await identity(req.headers.authorization, 'device');
            const { id: sessionId } = idSchema.parse(req.params);
            const { launchId } = z.object({ launchId: z.string().uuid() }).strict().parse(req.body);
            return accessTransaction(async tx => {
                const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId } });
                if (!run || run.hostOwnerId !== host.userId || run.launchId !== launchId || run.state !== 'pending') throw new AccessError(409, 'launch_unavailable', '启动请求已领取或已失效');
                await authorizeDeviceRun(tx, sessionId);
                const [session, memberAccount, hostMachine] = await Promise.all([
                    tx.session.findUniqueOrThrow({ where: { id: sessionId } }),
                    tx.account.findUnique({ where: { id: run.accountId }, select: { username: true } }),
                    tx.machine.findUnique({ where: { id: run.machineId }, select: { accountId: true, metadata: true, dataEncryptionKey: true } }),
                ]);
                let hostPoolId: string | undefined;
                if (hostMachine?.dataEncryptionKey) {
                    try {
                        const hostMeta = await lmcAuth.withResourceKey(
                            tx,
                            { accountId: hostMachine.accountId, ownerKey: hostMachine.dataEncryptionKey, keyMode: 'sealed' },
                            (hostKey) => decryptResourceJson(hostKey, hostMachine.metadata),
                        ) as Record<string, unknown> | null;
                        const cliAccts = hostMeta?.cliAccounts && typeof hostMeta.cliAccounts === 'object' && !Array.isArray(hostMeta.cliAccounts)
                            ? hostMeta.cliAccounts as Record<string, unknown>
                            : null;
                        const slot = cliAccts?.[run.engine] && typeof cliAccts[run.engine] === 'object' && !Array.isArray(cliAccts[run.engine])
                            ? cliAccts[run.engine] as Record<string, unknown>
                            : null;
                        if (typeof slot?.poolId === 'string' && /^[A-Za-z0-9._-]{1,191}$/.test(slot.poolId)) {
                            hostPoolId = slot.poolId;
                        }
                    } catch {
                        // Best-effort poolId resolution for 3D cluster health telemetry.
                    }
                }
                // The robot and quick-ask markers live in encrypted metadata, so read them before issuing
                // the session credential: scope restrictions must apply from the session's very first request.
                const sessionScopeExtras = await lmcAuth.withResourceKey(
                    tx,
                    { accountId: run.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                    (metaKey) => {
                        const meta = decryptResourceJson(metaKey, session.metadata);
                        const botScope = botScopeFromSessionMetadata(meta);
                        const quickAskScope = quickAskScopeFromSessionMetadata(meta);
                        const confidentialScope = confidentialScopeFromSessionMetadata(meta)
                            ?? (isConfidentialSessionTag(session.tag) ? { confidential: true as const } : undefined);
                        return (botScope || quickAskScope || confidentialScope)
                            ? { ...botScope, ...quickAskScope, ...confidentialScope }
                            : undefined;
                    },
                );
                const token = await lmcAuth.createSessionToken(tx, run.accountId, sessionId, run.machineId, sessionScopeExtras);
                await tx.lmcDeviceRun.update({ where: { sessionId }, data: { state: 'claimed' } });
                return lmcAuth.withResourceKey(tx, { accountId: run.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' }, async key => {
                    const rawDecryptedMeta = decryptResourceJson(key, session.metadata) as Record<string, unknown>;
                    const decryptedMeta = hostPoolId
                        ? { ...rawDecryptedMeta, clusterPoolId: hostPoolId }
                        : rawDecryptedMeta;
                    const launch = (decryptedMeta && typeof decryptedMeta.sharedLaunch === 'object' && decryptedMeta.sharedLaunch && !Array.isArray(decryptedMeta.sharedLaunch))
                        ? decryptedMeta.sharedLaunch as Record<string, unknown>
                        : {};
                    const {
                        modelMode: resolvedModelMode,
                        effortLevel: resolvedEffortLevel,
                        permissionMode: resolvedPermissionMode,
                        fastMode: resolvedFastMode,
                    } = resolveSharedRuntimeLaunchModes(decryptedMeta, launch);
                    const provenance = transferProvenanceStore.getForTarget(sessionId, run.accountId);
                    const clusterManaged = decryptedMeta?.clusterManaged === true || clusterStore.getMachineMode(run.machineId) === 'cluster';
                    let clusterSyncHint: { hasVault: boolean; headSeq: number; nativeSessionId?: string; codexRelPath?: string } | undefined;
                    let clusterLeaseEpoch = typeof decryptedMeta?.clusterLeaseEpoch === 'number' && Number.isInteger(decryptedMeta.clusterLeaseEpoch) && decryptedMeta.clusterLeaseEpoch >= 0
                        ? decryptedMeta.clusterLeaseEpoch
                        : undefined;
                    if (clusterManaged) {
                        try {
                            const vault = readVaultMeta(sessionId);
                            if (vault) {
                                clusterLeaseEpoch = Math.max(clusterLeaseEpoch ?? 0, vault.leaseEpoch);
                                if (vault.engine === run.engine) {
                                    clusterSyncHint = {
                                        hasVault: true,
                                        headSeq: vault.headSeq,
                                        ...(/^[a-zA-Z0-9._-]{1,128}$/.test(vault.nativeSessionId) ? { nativeSessionId: vault.nativeSessionId } : {}),
                                        ...(vault.codexRelPath ? { codexRelPath: vault.codexRelPath } : {}),
                                    };
                                } else {
                                    // Engine switched: keep leaseEpoch monotonic while skipping
                                    // cross-engine vault restore; rollback preserves the old vault.
                                    clusterSyncHint = { hasVault: false, headSeq: 0 };
                                }
                            } else {
                                clusterSyncHint = { hasVault: false, headSeq: 0 };
                            }
                        } catch {
                            clusterSyncHint = { hasVault: false, headSeq: 0 };
                        }
                    }
                    const hasNativeResumeId = (
                        (run.engine === 'agy' && typeof decryptedMeta.agyConversationId === 'string' && decryptedMeta.agyConversationId.trim().length > 0)
                        || (run.engine === 'codex' && typeof decryptedMeta.codexThreadId === 'string' && decryptedMeta.codexThreadId.trim().length > 0)
                        || (run.engine === 'claude' && typeof decryptedMeta.claudeSessionId === 'string' && decryptedMeta.claudeSessionId.trim().length > 0)
                    );
                    const runtimeUsername = memberPolicyStore.resolveRuntimeUsername(run.accountId, memberAccount?.username);
                    return SharedRuntimeSchema.parse({
                        sessionId,
                        machineId: run.machineId,
                        accountId: run.accountId,
                        ...(runtimeUsername ? { accountUsername: runtimeUsername } : {}),
                        engine: run.engine,
                        ...(typeof launch.project === 'string' && launch.project ? { project: launch.project } : {}),
                        ...(resolvedModelMode ? { modelMode: resolvedModelMode } : {}),
                        ...(resolvedEffortLevel ? { effortLevel: resolvedEffortLevel } : {}),
                        ...(resolvedPermissionMode ? { permissionMode: resolvedPermissionMode } : {}),
                        ...(resolvedFastMode ? { fastMode: true } : {}),
                        token,
                        key: Buffer.from(key).toString('base64'),
                        publicKey: await lmcAuth.resourcePublicKey(tx, run.accountId),
                        resume: session.seq > 0 || hasNativeResumeId,
                        seq: session.seq,
                        metadata: decryptedMeta,
                        ...(clusterManaged ? { clusterManaged: true, clusterLeaseEpoch: clusterLeaseEpoch ?? 1 } : {}),
                        ...(clusterSyncHint ? { clusterSync: clusterSyncHint } : {}),
                        ...(provenance ? {
                            transferProvenance: {
                                sourceAccountId: provenance.sourceAccountId,
                                sourceIsHostOwner: provenance.sourceIsHostOwner,
                                sourceWorkspaceDir: provenance.sourceWorkspaceDir ?? null,
                                agyConversationId: provenance.agyConversationId ?? null,
                                claudeSessionId: provenance.claudeSessionId ?? null,
                                codexThreadId: provenance.codexThreadId ?? null,
                                transferredAt: provenance.transferredAt,
                            },
                        } : {}),
                    });
                });
            });
        });
        scope.post('/v1/lmc/runtime/:id/resume', async req => {
            const actor = await identity(req.headers.authorization, 'web');
            const { id: sessionId } = idSchema.parse(req.params);
            return resumeSessionForActor({ actorId: actor.userId, sessionId });
        });
        // Safe in-place refresh for shared-device member sessions:
        // drives the exact same `sessionConfigState` lifecycle (`queued/preflight` ->
        // `refreshing` -> `verifying` -> `applied`/`error`) as direct owner sessions so
        // members see the 4-step SessionRefreshBanner and never flash Archived during handoff.
        const refreshBodySchema = z.object({
            autoReload: z.boolean().optional(),
            expectedMcpRevision: z.string().trim().min(1).max(64).optional(),
        }).optional();

        scope.post('/v1/lmc/runtime/:id/refresh', async req => {
            const actor = await identity(req.headers.authorization, 'web');
            const { id: sessionId } = idSchema.parse(req.params);
            const hasBody = req.body !== undefined && req.body !== null && (typeof req.body !== 'string' || req.body.trim().length > 0);
            const refreshBody = hasBody ? refreshBodySchema.safeParse(req.body) : { success: true as const, data: undefined };
            if (!refreshBody.success) {
                throw new AccessError(400, 'invalid_request', '刷新会话请求参数格式无效');
            }
            const autoReload = refreshBody.data?.autoReload === true;
            const expectedMcpRevision = refreshBody.data?.expectedMcpRevision;
            const launchId = randomUUID();
            const requestedAt = Date.now();
            type PreparedRefresh =
                | { kind: 'skip'; status: 'queued' | 'skipped'; reason?: 'preflight_failed' | 'session_busy' | 'already_current'; failedMcpIds?: string[] }
                | { kind: 'proceed'; runAccountId: string; dataEncryptionKey: Uint8Array | null };
            const prepared: PreparedRefresh = await accessTransaction(async tx => {
                const { session } = await requireSessionAction(tx, actor.userId, sessionId, 'configure');
                const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId } });
                if (!run) throw new AccessError(404, 'not_found', '共享设备会话不存在');
                const access = await requireMachineExecution(tx, run.accountId, run.machineId, run.engine);
                if (access.machine.accountId !== run.hostOwnerId) throw new AccessError(409, 'device_changed', '设备归属已变化');
                if (['pending', 'claimed'].includes(run.state) && Date.now() - run.updatedAt.getTime() < 120_000) {
                    if (autoReload) {
                        return { kind: 'skip', status: 'queued' };
                    }
                    throw new AccessError(409, 'start_in_progress', '会话正在刷新启动中，请稍候再试');
                }
                if (autoReload) {
                    let preExistingFailedMcpIds: string[] = [];
                    if (!session.active && run.state !== 'active') {
                        return { kind: 'skip', status: 'skipped', reason: 'session_busy' };
                    }
                    if (isSessionCurrentlyThinking(sessionId)) {
                        return { kind: 'skip', status: 'skipped', reason: 'session_busy' };
                    }
                    if (session.dataEncryptionKey) {
                        try {
                            const { currentMeta, currentAgentState } = await lmcAuth.withResourceKey(
                                tx,
                                { accountId: run.accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                                key => {
                                    const rawMeta = session.metadata ? decryptResourceJson(key, session.metadata) : null;
                                    const rawState = session.agentState ? decryptResourceJson(key, session.agentState) : null;
                                    return {
                                        currentMeta: rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta) ? rawMeta as Record<string, unknown> : null,
                                        currentAgentState: rawState && typeof rawState === 'object' && !Array.isArray(rawState) ? rawState as Record<string, unknown> : null,
                                    };
                                },
                            );
                            preExistingFailedMcpIds = Array.isArray(currentMeta?.preExistingFailedMcpIds)
                                ? currentMeta!.preExistingFailedMcpIds.filter((id): id is string => typeof id === 'string')
                                : [];
                            const orch = currentMeta?.orchestration && typeof currentMeta.orchestration === 'object'
                                ? currentMeta.orchestration as { role?: unknown; board?: Array<{ state?: unknown }> }
                                : null;
                            if (orch?.role === 'worker') {
                                return { kind: 'skip', status: 'skipped', reason: 'session_busy' };
                            }
                            if (orch?.role === 'hub' && Array.isArray(orch.board) && orch.board.some((entry) => entry?.state === 'dispatched')) {
                                return { kind: 'skip', status: 'skipped', reason: 'session_busy' };
                            }
                            const pendingRequests = currentAgentState?.requests && typeof currentAgentState.requests === 'object'
                                ? Object.keys(currentAgentState.requests as Record<string, unknown>).length
                                : 0;
                            const queuedCount = Array.isArray(currentAgentState?.queue) ? currentAgentState.queue.length : 0;
                            if (pendingRequests > 0 || queuedCount > 0) {
                                return { kind: 'skip', status: 'skipped', reason: 'session_busy' };
                            }
                            if (expectedMcpRevision && currentMeta?.appliedMcpRevision === expectedMcpRevision) {
                                return { kind: 'skip', status: 'skipped', reason: 'already_current' };
                            }
                            if (expectedMcpRevision && currentMeta?.lastFailedAutoReloadMcpRevision === expectedMcpRevision) {
                                return { kind: 'skip', status: 'skipped', reason: 'preflight_failed' };
                            }
                        } catch {
                            // Fail safe on unreadable state: do not interrupt a potentially busy session.
                            return { kind: 'skip', status: 'skipped', reason: 'session_busy' };
                        }
                    }
                    const runAcct = await tx.account.findUnique({ where: { id: run.accountId }, select: { role: true } });
                    const runRole = (runAcct?.role === 'admin' || runAcct?.role === 'executive' || runAcct?.role === 'co_admin' ? runAcct.role : 'member') as AccountRole;
                    const runAudienceCtx = await loadAccountAudienceContext(run.accountId).catch(() => null);
                    const preflight = marketplaceStore.validateEnabledMcpsForPreflight(run.accountId, runRole, preExistingFailedMcpIds, runAudienceCtx);
                    if (!preflight.ok) {
                        return { kind: 'skip', status: 'skipped', reason: 'preflight_failed', failedMcpIds: preflight.failedMcpIds };
                    }
                }
                await tx.lmcDeviceRun.update({
                    where: { sessionId },
                    data: { state: 'pending', launchId, policyVersion: access.version },
                });
                await tx.lmcAccessAudit.create({
                    data: { actorId: actor.userId, kind: 'session', targetId: sessionId, action: autoReload ? 'device.session.auto_refresh' : 'device.session.refresh' },
                });
                return {
                    kind: 'proceed',
                    runAccountId: run.accountId,
                    dataEncryptionKey: session.dataEncryptionKey,
                };
            });

            if (prepared.kind === 'skip') {
                return {
                    status: prepared.status,
                    ...(prepared.reason ? { reason: prepared.reason } : {}),
                    ...(prepared.failedMcpIds?.length ? { failedMcpIds: prepared.failedMcpIds } : {}),
                };
            }

            // Stamp initial preflight/queued progress immediately before returning so the
            // 4-step SessionRefreshBanner appears at once and archive guards lock in.
            await patchSharedSessionRefreshMetadata(sessionId, prepared.runAccountId, {
                lifecycleState: 'running',
                archivedBy: undefined,
                sessionConfigState: 'queued',
                sessionConfigStage: 'preflight',
                sessionConfigRequestedAt: requestedAt,
                sessionConfigUpdatedAt: requestedAt,
                sessionConfigError: undefined,
                sessionConfigErrorKind: undefined,
            }).catch(() => {});

            const runRefreshLifecycle = async () => {
                try {
                    await patchSharedSessionRefreshMetadata(sessionId, prepared.runAccountId, {
                        lifecycleState: 'running',
                        archivedBy: undefined,
                        sessionConfigState: 'refreshing',
                        sessionConfigStage: undefined,
                        sessionConfigUpdatedAt: Date.now(),
                    }).catch(() => {});

                    // Gracefully stop the active shared runner if it is currently connected.
                    let stoppedOldRunner = false;
                    try {
                        const oldTarget = await sharedActionTarget(prepared.runAccountId, sessionId, 'killSession');
                        if (prepared.dataEncryptionKey) {
                            const killParams = await db.$transaction(tx => lmcAuth.withResourceKey(
                                tx,
                                { accountId: prepared.runAccountId, ownerKey: prepared.dataEncryptionKey!, keyMode: 'sealed' },
                                key => encryptResourceJson(key, {}),
                            ));
                            await oldTarget.timeout(4_000).emitWithAck('rpc-request', { method: `${sessionId}:killSession`, params: killParams }).catch(() => {});
                            stoppedOldRunner = true;
                        }
                    } catch {
                        // Runner was already offline or stopped.
                    }

                    if (stoppedOldRunner) {
                        const disconnectDeadline = Date.now() + 8_000;
                        while (Date.now() < disconnectDeadline) {
                            try {
                                await sharedActionTarget(prepared.runAccountId, sessionId, 'killSession');
                                await new Promise((r) => setTimeout(r, 250));
                            } catch {
                                break;
                            }
                        }
                        // Brief settle window for the daemon to reap the exited child process and release conversation DB locks.
                        await new Promise((r) => setTimeout(r, 600));
                    }

                    // Immediately clear any transient `lifecycleState: 'archived'` written by the
                    // exiting runner and advance the banner to step 4 (verifying).
                    await patchSharedSessionRefreshMetadata(sessionId, prepared.runAccountId, {
                        lifecycleState: 'running',
                        archivedBy: undefined,
                        sessionConfigState: 'verifying',
                        sessionConfigStage: undefined,
                        sessionConfigUpdatedAt: Date.now(),
                    }).catch(() => {});

                    await dispatchSharedDeviceRun(sessionId, {
                        refresh: true,
                        replaceZombie: true,
                        ...(autoReload ? { autoReload: true, ...(expectedMcpRevision ? { expectedMcpRevision } : {}) } : {}),
                    });

                    await transformSharedSessionMetadata(sessionId, prepared.runAccountId, (currentMeta) => {
                        if (currentMeta.sessionConfigErrorKind === 'auto_reload_rolled_back') {
                            return { nextMeta: currentMeta, result: true, skipWrite: true };
                        }
                        const nextMeta: Record<string, unknown> = {
                            ...currentMeta,
                            lifecycleState: 'running',
                            sessionConfigState: 'applied',
                            sessionConfigUpdatedAt: Date.now(),
                        };
                        delete nextMeta.archivedBy;
                        delete nextMeta.archiveReason;
                        delete nextMeta.sessionConfigStage;
                        delete nextMeta.sessionConfigError;
                        delete nextMeta.sessionConfigErrorKind;
                        return { nextMeta, result: true };
                    }).catch(() => {});
                } catch (error) {
                    const errMsg = error instanceof AccessError
                        ? error.message
                        : (error instanceof Error && error.message ? error.message.slice(0, 300) : '刷新会话失败，请稍后重试');
                    await db.lmcDeviceRun.updateMany({
                        where: { sessionId, launchId, state: { in: ['pending', 'claimed'] } },
                        data: { state: 'inactive' },
                    }).catch(() => {});
                    await patchSharedSessionRefreshMetadata(sessionId, prepared.runAccountId, {
                        lifecycleState: 'running',
                        archivedBy: undefined,
                        sessionConfigState: 'error',
                        sessionConfigStage: undefined,
                        sessionConfigError: errMsg,
                        sessionConfigErrorKind: 'relaunch',
                        sessionConfigUpdatedAt: Date.now(),
                    }).catch(() => {});
                }
            };

            void runRefreshLifecycle();
            return { status: 'queued', type: 'success', sessionId };
        });

        const switchEngineBodySchema = z.object({
            engine: z.enum(['claude', 'codex', 'agy']),
            model: z.string().trim().min(1).max(160).optional(),
            permissionMode: z.string().trim().min(1).max(64).optional(),
            fallbackBriefing: z.string().max(32_000).optional(),
        }).strict();

        // Server-mediated in-session engine switch for shared-device member sessions:
        // verifies ownership, target-engine authorization, and member model policy fail-closed,
        // stops the outgoing runner, arms `pendingHandoff` with compiled transcript context,
        // and relaunches on the target engine with full rollback on failure.
        scope.post('/v1/lmc/runtime/:id/switch-engine', { bodyLimit: 512 * 1024 }, async req => {
            const actor = await identity(req.headers.authorization, 'web');
            const { id: sessionId } = idSchema.parse(req.params);
            const parsedBody = switchEngineBodySchema.safeParse(req.body);
            if (!parsedBody.success) {
                throw new AccessError(400, 'invalid_input', '切换引擎参数无效');
            }
            const body = parsedBody.data;
            const launchId = randomUUID();
            const requestedAt = Date.now();

            const precheck = await accessTransaction(async tx => {
                await requireSessionAction(tx, actor.userId, sessionId, 'configure');
                const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId } });
                if (!run || run.accountId !== actor.userId) {
                    throw new AccessError(404, 'not_found', '共享设备会话不存在');
                }
                let sameHostAuthorized = false;
                try {
                    const access = await requireMachineExecution(tx, run.accountId, run.machineId, body.engine);
                    sameHostAuthorized = access.machine.accountId === run.hostOwnerId;
                } catch (err) {
                    if (!(err instanceof AccessError && (err.code === 'device_forbidden' || err.code === 'engine_forbidden'))) {
                        throw err;
                    }
                }
                return {
                    runAccountId: run.accountId,
                    hostOwnerId: run.hostOwnerId,
                    machineId: run.machineId,
                    sameHostAuthorized,
                };
            });

            // Prefer staying on the existing host when it is online and authorized for the target
            // engine; otherwise seamlessly relocate onto the best healthy authorized host so members
            // whose previous host or CLI was revoked can still switch engines without losing context.
            let targetCandidate: {
                machineId: string;
                hostOwnerId: string;
                hostName: string;
                clusterManaged: boolean;
                relocated: boolean;
            } | null = null;

            if (precheck.sameHostAuthorized) {
                try {
                    await sharedMachineTarget(precheck.hostOwnerId, precheck.machineId);
                    targetCandidate = {
                        machineId: precheck.machineId,
                        hostOwnerId: precheck.hostOwnerId,
                        hostName: '',
                        clusterManaged: false,
                        relocated: false,
                    };
                } catch {
                    targetCandidate = null;
                }
            }

            if (!targetCandidate) {
                const resolver = getSwitchEngineTargetResolver();
                const fallback = resolver
                    ? await resolver({ accountId: precheck.runAccountId, engine: body.engine })
                    : null;
                if (fallback) {
                    await sharedMachineTarget(fallback.hostOwnerId, fallback.machineId);
                    targetCandidate = {
                        ...fallback,
                        relocated: fallback.machineId !== precheck.machineId,
                    };
                } else if (precheck.sameHostAuthorized) {
                    await sharedMachineTarget(precheck.hostOwnerId, precheck.machineId);
                }
            }

            const prepared = await accessTransaction(async tx => {
                const { session } = await requireSessionAction(tx, actor.userId, sessionId, 'configure');
                if (session.accountId !== actor.userId) {
                    throw new AccessError(403, 'owner_only', '仅会话所属账号可切换会话引擎');
                }
                const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId } });
                if (!run || run.accountId !== actor.userId) {
                    throw new AccessError(404, 'not_found', '共享设备会话不存在');
                }
                if (run.engine !== 'claude' && run.engine !== 'codex' && run.engine !== 'agy') {
                    throw new AccessError(400, 'unsupported_engine', '当前引擎不支持会话内切换');
                }
                if (run.engine === body.engine) {
                    throw new AccessError(400, 'same_engine', '当前会话已在该引擎运行');
                }
                const chosenMachineId = targetCandidate?.machineId ?? run.machineId;
                const access = await requireMachineExecution(tx, run.accountId, chosenMachineId, body.engine);
                const relocated = chosenMachineId !== run.machineId;
                if (!relocated && access.machine.accountId !== run.hostOwnerId) {
                    throw new AccessError(409, 'device_changed', '设备归属已变化');
                }
                const actorAccount = await tx.account.findUnique({ where: { id: run.accountId }, select: { role: true } });
                const actorRole = actorAccount?.role ?? 'member';
                assertModelSelectionAllowed({
                    role: actorRole,
                    policy: resolveEffectiveMemberPolicy(run.accountId, actorRole),
                    engine: body.engine,
                    modelMode: body.model ?? null,
                    effortLevel: null,
                    fastMode: null,
                    sessionRole: 'interactive',
                });
                if (['pending', 'claimed'].includes(run.state) && Date.now() - run.updatedAt.getTime() < 120_000) {
                    throw new AccessError(409, 'start_in_progress', '会话正在刷新或切换中，请稍候再试');
                }
                await tx.lmcDeviceRun.update({
                    where: { sessionId },
                    data: { state: 'pending', launchId, policyVersion: access.version },
                });
                await tx.lmcAccessAudit.create({
                    data: {
                        actorId: actor.userId,
                        kind: 'session',
                        targetId: sessionId,
                        action: 'device.session.switch_engine',
                        before: { engine: run.engine, machineId: run.machineId },
                        after: { engine: body.engine, machineId: chosenMachineId, relocated },
                    },
                });
                return {
                    runAccountId: run.accountId,
                    fromEngine: run.engine as 'claude' | 'codex' | 'agy',
                    fromMachineId: run.machineId,
                    fromHostOwnerId: run.hostOwnerId,
                    fromPolicyVersion: run.policyVersion,
                    targetMachineId: chosenMachineId,
                    targetHostOwnerId: access.machine.accountId,
                    targetPolicyVersion: access.version,
                    targetHostName: targetCandidate?.hostName ?? '',
                    targetClusterManaged: targetCandidate?.clusterManaged ?? false,
                    relocated,
                    dataEncryptionKey: session.dataEncryptionKey,
                };
            });

            await patchSharedSessionRefreshMetadata(sessionId, prepared.runAccountId, {
                lifecycleState: 'running',
                archivedBy: undefined,
                sessionConfigState: 'queued',
                sessionConfigStage: 'preflight',
                sessionConfigRequestedAt: requestedAt,
                sessionConfigUpdatedAt: requestedAt,
                sessionConfigError: undefined,
                sessionConfigErrorKind: undefined,
            }).catch(() => {});

            const runSwitchLifecycle = async () => {
                let rollbackPatch: Record<string, unknown> | null = null;
                let advancedVaultEpoch: number | null = null;
                try {
                    await patchSharedSessionRefreshMetadata(sessionId, prepared.runAccountId, {
                        lifecycleState: 'running',
                        archivedBy: undefined,
                        sessionConfigState: 'refreshing',
                        sessionConfigStage: undefined,
                        sessionConfigUpdatedAt: Date.now(),
                    }).catch(() => {});

                    // Gracefully stop the outgoing shared runner if connected.
                    let stoppedOldRunner = false;
                    try {
                        const oldTarget = await sharedActionTarget(prepared.runAccountId, sessionId, 'killSession');
                        if (prepared.dataEncryptionKey) {
                            const killParams = await db.$transaction(tx => lmcAuth.withResourceKey(
                                tx,
                                { accountId: prepared.runAccountId, ownerKey: prepared.dataEncryptionKey!, keyMode: 'sealed' },
                                key => encryptResourceJson(key, {}),
                            ));
                            await oldTarget.timeout(4_000).emitWithAck('rpc-request', { method: `${sessionId}:killSession`, params: killParams }).catch(() => {});
                            stoppedOldRunner = true;
                        }
                    } catch {
                        // Outgoing runner was already offline or on a revoked host.
                    }

                    if (stoppedOldRunner) {
                        const disconnectDeadline = Date.now() + 8_000;
                        while (Date.now() < disconnectDeadline) {
                            try {
                                await sharedActionTarget(prepared.runAccountId, sessionId, 'killSession');
                                await new Promise((r) => setTimeout(r, 250));
                            } catch {
                                break;
                            }
                        }
                        await new Promise((r) => setTimeout(r, 600));
                    }

                    let compiledBriefing = body.fallbackBriefing ?? null;
                    if (!compiledBriefing && prepared.relocated && prepared.dataEncryptionKey) {
                        const compiler = getSwitchHandoffBriefingCompiler();
                        if (compiler) {
                            compiledBriefing = await compiler({
                                sessionId,
                                accountId: prepared.runAccountId,
                                dataEncryptionKey: prepared.dataEncryptionKey,
                                fromEngine: prepared.fromEngine,
                                sourceHostLabel: null,
                            }).catch(() => null);
                        }
                    }

                    const switched = await db.lmcDeviceRun.updateMany({
                        where: { sessionId, launchId, state: 'pending' },
                        data: {
                            engine: body.engine,
                            ...(prepared.relocated
                                ? {
                                    machineId: prepared.targetMachineId,
                                    hostOwnerId: prepared.targetHostOwnerId,
                                    policyVersion: prepared.targetPolicyVersion,
                                }
                                : {}),
                        },
                    });
                    if (switched.count === 0) {
                        return;
                    }

                    let relocationLeaseEpoch: number | undefined;
                    if (prepared.relocated) {
                        const vault = (() => {
                            try { return readVaultMeta(sessionId); } catch { return null; }
                        })();
                        if (vault) {
                            const nextEpoch = (vault.leaseEpoch ?? 0) + 1;
                            relocationLeaseEpoch = advanceClusterLease(sessionId, prepared.targetMachineId, nextEpoch);
                            advancedVaultEpoch = relocationLeaseEpoch;
                        }
                    }

                    let allowPortableSsh = true;
                    rollbackPatch = await transformSharedSessionMetadata(sessionId, prepared.runAccountId, (currentMeta) => {
                        allowPortableSsh = shouldSyncPortableSshForSessionMetadata(currentMeta);
                        const built = buildSharedSwitchMetadataPatch(currentMeta, {
                            fromEngine: prepared.fromEngine,
                            toEngine: body.engine,
                            modelMode: body.model ?? null,
                            permissionMode: body.permissionMode ?? null,
                            fallbackBriefing: compiledBriefing,
                            relocation: prepared.relocated
                                ? {
                                    targetMachineId: prepared.targetMachineId,
                                    targetHostName: prepared.targetHostName,
                                    targetClusterManaged: prepared.targetClusterManaged,
                                    leaseEpoch: relocationLeaseEpoch,
                                }
                                : null,
                            now: Date.now(),
                        });
                        return { nextMeta: built.nextMeta, result: built.rollbackPatch };
                    });
                    if (!rollbackPatch) {
                        throw new AccessError(409, 'metadata_conflict', '更新会话切换状态失败，请重试');
                    }

                    if (prepared.relocated && allowPortableSsh) {
                        await ensurePortableSshProfileOnHost(prepared.runAccountId, prepared.targetMachineId).catch(() => {});
                    }

                    await dispatchSharedDeviceRun(sessionId, { refresh: true, replaceZombie: true });

                    await transformSharedSessionMetadata(sessionId, prepared.runAccountId, (currentMeta) => {
                        if (currentMeta.sessionConfigErrorKind === 'auto_reload_rolled_back') {
                            return { nextMeta: currentMeta, result: true, skipWrite: true };
                        }
                        const nextMeta: Record<string, unknown> = {
                            ...currentMeta,
                            lifecycleState: 'running',
                            sessionConfigState: 'applied',
                            sessionConfigUpdatedAt: Date.now(),
                        };
                        delete nextMeta.archivedBy;
                        delete nextMeta.archiveReason;
                        delete nextMeta.sessionConfigStage;
                        delete nextMeta.sessionConfigError;
                        delete nextMeta.sessionConfigErrorKind;
                        return { nextMeta, result: true };
                    }).catch(() => {});
                } catch (error) {
                    const errMsg = error instanceof AccessError
                        ? error.message
                        : (error instanceof Error && error.message ? error.message.slice(0, 300) : '切换引擎失败，请稍后重试');
                    const rolledBackRun = await db.lmcDeviceRun.updateMany({
                        where: { sessionId, launchId },
                        data: {
                            engine: prepared.fromEngine,
                            machineId: prepared.fromMachineId,
                            hostOwnerId: prepared.fromHostOwnerId,
                            policyVersion: prepared.fromPolicyVersion,
                            state: 'inactive',
                        },
                    }).catch(() => ({ count: 0 }));
                    if (rolledBackRun.count > 0) {
                        const restoredPatch: Record<string, unknown> = { ...(rollbackPatch ?? {}) };
                        if (prepared.relocated && advancedVaultEpoch !== null) {
                            try {
                                restoredPatch.clusterLeaseEpoch = advanceClusterLease(sessionId, prepared.fromMachineId, advancedVaultEpoch + 1);
                            } catch {
                                // Best-effort lease rollback; never trigger unhandledRejection.
                            }
                        }
                        await patchSharedSessionRefreshMetadata(sessionId, prepared.runAccountId, {
                            ...restoredPatch,
                            lifecycleState: 'running',
                            archivedBy: undefined,
                            sessionConfigState: 'error',
                            sessionConfigStage: undefined,
                            sessionConfigError: errMsg,
                            sessionConfigErrorKind: 'relaunch',
                            sessionConfigUpdatedAt: Date.now(),
                        }).catch(() => {});
                    }
                }
            };

            void runSwitchLifecycle();
            return {
                status: 'refreshing',
                type: 'success',
                sessionId,
                fromEngine: prepared.fromEngine,
                toEngine: body.engine,
                engine: body.engine,
                machineId: prepared.targetMachineId,
                previousMachineId: prepared.fromMachineId,
                relocated: prepared.relocated,
            };
        });
        // Server-mediated rewind-point listing for members' own sessions on shared
        // or cluster devices: verifies ownership and machine/engine authorization,
        // passes the member's isolated `sharedAccountId`, and queries the host
        // daemon's native rewind-point RPC across Claude, Codex, and Antigravity.
        scope.post('/v1/lmc/runtime/:id/rewind-points', { bodyLimit: 1024 }, async req => {
            const actor = await identity(req.headers.authorization, 'web');
            const { id: sourceSessionId } = idSchema.parse(req.params);

            const prep = await accessTransaction(async tx => {
                const sourceSession = await tx.session.findUnique({
                    where: { id: sourceSessionId },
                    select: { id: true, accountId: true, metadata: true, dataEncryptionKey: true },
                });
                if (!sourceSession || sourceSession.accountId !== actor.userId) {
                    throw new AccessError(404, 'not_found', '仅支持查看您自己的会话回溯点');
                }
                if (!sourceSession.dataEncryptionKey) {
                    throw new AccessError(409, 'legacy_key', '旧会话密钥版本暂不支持回溯复制');
                }
                const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId: sourceSessionId } });
                if (!run || run.accountId !== actor.userId) {
                    throw new AccessError(404, 'not_found', '共享设备会话不存在');
                }
                const access = await requireMachineExecution(tx, actor.userId, run.machineId, run.engine);
                if (access.machine.accountId !== run.hostOwnerId) {
                    throw new AccessError(409, 'device_changed', '设备归属已变化');
                }
                if (!access.machine.dataEncryptionKey) {
                    throw new AccessError(409, 'legacy_key', '宿主机密钥版本不支持共享回溯复制');
                }
                const sourceMeta = await lmcAuth.withResourceKey(
                    tx,
                    { accountId: actor.userId, ownerKey: sourceSession.dataEncryptionKey, keyMode: 'sealed' },
                    key => decryptResourceJson(key, sourceSession.metadata),
                ) as Record<string, unknown> | null;
                const botMarker = sourceMeta?.dingtalkBot && typeof sourceMeta.dingtalkBot === 'object' && !Array.isArray(sourceMeta.dingtalkBot)
                    ? (sourceMeta.dingtalkBot as Record<string, unknown>)
                    : null;
                const isGroupBotSource = botMarker?.mode === 'group' || botMarker?.botMode === 'group';
                const isQuickAskSource = Boolean(
                    sourceMeta?.loungeQuickAsk && typeof sourceMeta.loungeQuickAsk === 'object' && !Array.isArray(sourceMeta.loungeQuickAsk),
                );
                const isConfidentialSource = Boolean(confidentialScopeFromSessionMetadata(sourceMeta));
                if (isGroupBotSource || isQuickAskSource || isConfidentialSource) {
                    throw new AccessError(403, 'isolated_session_fork_forbidden', '群聊机器人、决策台快问或机密专属会话不支持分叉为普通会话');
                }
                const directory = typeof sourceMeta?.path === 'string' ? sourceMeta.path.trim() : '';
                if (!directory) {
                    throw new AccessError(409, 'fork_metadata_missing', '原会话缺少工作目录信息，无法读取回溯点');
                }
                const sharedAccountIdField = actor.userId !== access.machine.accountId ? { sharedAccountId: actor.userId } : {};
                let rpcMethod: string;
                let rpcPayload: Record<string, unknown>;
                if (run.engine === 'agy') {
                    const agyConversationId = typeof sourceMeta?.agyConversationId === 'string' ? sourceMeta.agyConversationId.trim() : '';
                    if (!agyConversationId) throw new AccessError(409, 'fork_metadata_missing', '原 Antigravity 会话尚未建立可回溯上下文，请先发送一条消息后再试');
                    rpcMethod = `${run.machineId}:agy-list-rewind-points`;
                    rpcPayload = { directory, agyConversationId, ...sharedAccountIdField };
                } else if (run.engine === 'codex') {
                    const codexThreadId = typeof sourceMeta?.codexThreadId === 'string' ? sourceMeta.codexThreadId.trim() : '';
                    if (!codexThreadId) throw new AccessError(409, 'fork_metadata_missing', '原 Codex 会话尚未建立可回溯线程，请先发送一条消息后再试');
                    rpcMethod = `${run.machineId}:codex-list-rewind-points`;
                    rpcPayload = { directory, codexThreadId, ...sharedAccountIdField };
                } else {
                    const claudeSessionId = typeof sourceMeta?.claudeSessionId === 'string' ? sourceMeta.claudeSessionId.trim() : '';
                    if (!claudeSessionId) throw new AccessError(409, 'fork_metadata_missing', '原 Claude 会话尚未建立可回溯上下文，请先发送一条消息后再试');
                    rpcMethod = `${run.machineId}:claude-list-rewind-points`;
                    rpcPayload = { directory, claudeSessionId, ...sharedAccountIdField };
                }
                const encryptedParams = await lmcAuth.withResourceKey(
                    tx,
                    { accountId: access.machine.accountId, ownerKey: access.machine.dataEncryptionKey, keyMode: 'sealed' },
                    key => encryptResourceJson(key, rpcPayload),
                );
                return {
                    engine: run.engine,
                    machine: {
                        id: access.machine.id,
                        accountId: access.machine.accountId,
                        dataEncryptionKey: access.machine.dataEncryptionKey,
                    },
                    rpcMethod,
                    encryptedParams,
                };
            });

            const hostSocket = await sharedMachineTarget(prep.machine.accountId, prep.machine.id);
            let rawResult: unknown;
            try {
                rawResult = await hostSocket.timeout(30_000).emitWithAck('rpc-request', {
                    method: prep.rpcMethod,
                    params: prep.encryptedParams,
                });
            } catch {
                throw new AccessError(504, 'rewind_timeout', '读取回溯点超时，请稍后重试');
            }
            if (typeof rawResult !== 'string') {
                throw new AccessError(409, 'rewind_unsupported', '宿主机 Agent 版本较旧或离线，暂不支持读取回溯点');
            }
            const decoded = await db.$transaction(tx => lmcAuth.withResourceKey(
                tx,
                { accountId: prep.machine.accountId, ownerKey: prep.machine.dataEncryptionKey, keyMode: 'sealed' },
                key => decryptResourceJson(key, rawResult as string),
            )) as Record<string, unknown> | null;
            if (!decoded || decoded.type !== 'success' || !Array.isArray(decoded.points)) {
                const rawErr = typeof (decoded?.errorMessage ?? decoded?.error) === 'string'
                    ? String(decoded?.errorMessage ?? decoded?.error).trim()
                    : '';
                const hasHostPath = /(?:\/(?:Users|home|var|tmp|Volumes|data)\/|[A-Za-z]:\\)/i.test(rawErr);
                const safeErr = rawErr && !hasHostPath
                    ? rawErr.slice(0, 200)
                    : '宿主机未能读取该会话的回溯点，请确认原会话上下文仍存在';
                throw new AccessError(409, 'rewind_failed', safeErr);
            }
            return {
                type: 'success' as const,
                kind: prep.engine,
                points: decoded.points,
            };
        });
        // Server-mediated Fork (and Side Chat) for members' own sessions running on shared devices:
        // verifies ownership & machine/engine authorization, invokes the host daemon's native
        // fork RPC (agy-fork-session / codex-fork-thread / claude-fork-session), creates a new
        // isolated shared-device session with lineage metadata, and dispatches it on the host.
        scope.post('/v1/lmc/runtime/:id/fork', { bodyLimit: 4096 }, async req => {
            const actor = await identity(req.headers.authorization, 'web');
            const { id: sourceSessionId } = idSchema.parse(req.params);
            const body = z.object({
                forkedFromMessageId: z.string().min(1).max(191).optional(),
                isSideChat: z.boolean().optional(),
                cutAfterUuid: z.string().min(1).max(191).optional(),
                cutAfterItemId: z.string().min(1).max(191).optional(),
                cutAfterMessageId: z.string().regex(/^step-\d{1,9}$/).optional(),
            }).strict().optional().parse(req.body ?? {});

            const prep = await accessTransaction(async tx => {
                const sourceSession = await tx.session.findUnique({
                    where: { id: sourceSessionId },
                    select: { id: true, accountId: true, metadata: true, dataEncryptionKey: true },
                });
                if (!sourceSession || sourceSession.accountId !== actor.userId) {
                    throw new AccessError(404, 'not_found', '仅支持分叉您自己的会话');
                }
                if (!sourceSession.dataEncryptionKey) {
                    throw new AccessError(409, 'legacy_key', '旧会话密钥版本暂不支持分叉');
                }
                const run = await tx.lmcDeviceRun.findUnique({ where: { sessionId: sourceSessionId } });
                if (!run || run.accountId !== actor.userId) {
                    throw new AccessError(404, 'not_found', '共享设备会话不存在');
                }
                const access = await requireMachineExecution(tx, actor.userId, run.machineId, run.engine);
                if (access.machine.accountId !== run.hostOwnerId) {
                    throw new AccessError(409, 'device_changed', '设备归属已变化');
                }
                if (!access.machine.dataEncryptionKey) {
                    throw new AccessError(409, 'legacy_key', '宿主机密钥版本不支持共享分叉');
                }
                const sourceMeta = await lmcAuth.withResourceKey(
                    tx,
                    { accountId: actor.userId, ownerKey: sourceSession.dataEncryptionKey, keyMode: 'sealed' },
                    key => decryptResourceJson(key, sourceSession.metadata),
                ) as Record<string, unknown> | null;
                const botMarker = sourceMeta?.dingtalkBot && typeof sourceMeta.dingtalkBot === 'object' && !Array.isArray(sourceMeta.dingtalkBot)
                    ? (sourceMeta.dingtalkBot as Record<string, unknown>)
                    : null;
                const isGroupBotSource = botMarker?.mode === 'group' || botMarker?.botMode === 'group';
                const isQuickAskSource = Boolean(
                    sourceMeta?.loungeQuickAsk && typeof sourceMeta.loungeQuickAsk === 'object' && !Array.isArray(sourceMeta.loungeQuickAsk),
                );
                const isConfidentialSource = Boolean(confidentialScopeFromSessionMetadata(sourceMeta));
                if (isGroupBotSource || isQuickAskSource || isConfidentialSource) {
                    throw new AccessError(403, 'isolated_session_fork_forbidden', '群聊机器人、决策台快问或机密专属会话不支持分叉为普通会话');
                }
                const directory = typeof sourceMeta?.path === 'string' ? sourceMeta.path.trim() : '';
                if (!directory) {
                    throw new AccessError(409, 'fork_metadata_missing', '原会话缺少工作目录信息，无法分叉');
                }
                const sharedAccountIdField = actor.userId !== access.machine.accountId ? { sharedAccountId: actor.userId } : {};
                let rpcMethod: string;
                let rpcPayload: Record<string, unknown>;
                if (run.engine === 'agy') {
                    const agyConversationId = typeof sourceMeta?.agyConversationId === 'string' ? sourceMeta.agyConversationId.trim() : '';
                    if (!agyConversationId) throw new AccessError(409, 'fork_metadata_missing', '原 Antigravity 会话尚未建立可分叉上下文，请先发送一条消息后再试');
                    rpcMethod = `${run.machineId}:agy-fork-session`;
                    rpcPayload = {
                        directory,
                        agyConversationId,
                        ...(body?.cutAfterMessageId ? { cutAfterMessageId: body.cutAfterMessageId } : {}),
                        ...sharedAccountIdField,
                    };
                } else if (run.engine === 'codex') {
                    const codexThreadId = typeof sourceMeta?.codexThreadId === 'string' ? sourceMeta.codexThreadId.trim() : '';
                    if (!codexThreadId) throw new AccessError(409, 'fork_metadata_missing', '原 Codex 会话尚未建立可分叉线程，请先发送一条消息后再试');
                    rpcMethod = body?.cutAfterItemId ? `${run.machineId}:codex-duplicate-thread` : `${run.machineId}:codex-fork-thread`;
                    rpcPayload = body?.cutAfterItemId
                        ? { directory, codexThreadId, cutAfterItemId: body.cutAfterItemId, ...sharedAccountIdField }
                        : { directory, codexThreadId, ...sharedAccountIdField };
                } else {
                    const claudeSessionId = typeof sourceMeta?.claudeSessionId === 'string' ? sourceMeta.claudeSessionId.trim() : '';
                    if (!claudeSessionId) throw new AccessError(409, 'fork_metadata_missing', '原 Claude 会话尚未建立可分叉上下文，请先发送一条消息后再试');
                    rpcMethod = body?.cutAfterUuid ? `${run.machineId}:claude-duplicate-session` : `${run.machineId}:claude-fork-session`;
                    rpcPayload = body?.cutAfterUuid
                        ? { directory, claudeSessionId, cutAfterUuid: body.cutAfterUuid, ...sharedAccountIdField }
                        : { directory, claudeSessionId, ...sharedAccountIdField };
                }
                const encryptedParams = await lmcAuth.withResourceKey(
                    tx,
                    { accountId: access.machine.accountId, ownerKey: access.machine.dataEncryptionKey, keyMode: 'sealed' },
                    key => encryptResourceJson(key, rpcPayload),
                );
                return {
                    run,
                    machine: {
                        id: access.machine.id,
                        accountId: access.machine.accountId,
                        dataEncryptionKey: access.machine.dataEncryptionKey,
                    },
                    policyVersion: access.version,
                    sourceMeta: sourceMeta ?? {},
                    rpcMethod,
                    encryptedParams,
                };
            });

            const hostSocket = await sharedMachineTarget(prep.machine.accountId, prep.machine.id);
            let rawFork: unknown;
            try {
                rawFork = await hostSocket.timeout(60_000).emitWithAck('rpc-request', {
                    method: prep.rpcMethod,
                    params: prep.encryptedParams,
                });
            } catch {
                throw new AccessError(504, 'fork_timeout', '宿主机分叉会话响应超时，请稍后重试');
            }
            if (typeof rawFork !== 'string') {
                throw new AccessError(409, 'fork_unsupported', '宿主机 Agent 版本较旧或离线，暂不支持分叉会话');
            }
            const forkDecoded = await db.$transaction(tx => lmcAuth.withResourceKey(
                tx,
                { accountId: prep.machine.accountId, ownerKey: prep.machine.dataEncryptionKey, keyMode: 'sealed' },
                key => decryptResourceJson(key, rawFork as string),
            )) as Record<string, unknown> | null;
            if (!forkDecoded || forkDecoded.type !== 'success') {
                const rawErr = typeof (forkDecoded?.errorMessage ?? forkDecoded?.error) === 'string'
                    ? String(forkDecoded?.errorMessage ?? forkDecoded?.error).trim().slice(0, 300)
                    : '宿主机未能完成会话分叉，请确认原会话上下文仍存在';
                throw new AccessError(409, 'fork_failed', rawErr);
            }

            const newAgyConversationId = typeof forkDecoded.newAgyConversationId === 'string' && forkDecoded.newAgyConversationId.trim()
                ? forkDecoded.newAgyConversationId.trim()
                : undefined;
            const newCodexThreadId = typeof forkDecoded.newCodexThreadId === 'string' && forkDecoded.newCodexThreadId.trim()
                ? forkDecoded.newCodexThreadId.trim()
                : undefined;
            const newClaudeSessionId = typeof forkDecoded.newClaudeSessionId === 'string' && forkDecoded.newClaudeSessionId.trim()
                ? forkDecoded.newClaudeSessionId.trim()
                : undefined;
            if (
                (prep.run.engine === 'agy' && !newAgyConversationId)
                || (prep.run.engine === 'codex' && !newCodexThreadId)
                || (prep.run.engine === 'claude' && !newClaudeSessionId)
            ) {
                throw new AccessError(502, 'fork_invalid_response', '宿主机返回了无效的分叉会话标识');
            }

            const created = await accessTransaction(async tx => {
                const access = await requireMachineExecution(tx, actor.userId, prep.run.machineId, prep.run.engine);
                const key = new Uint8Array(randomBytes(32));
                try {
                    const srcLaunch = (prep.sourceMeta.sharedLaunch && typeof prep.sourceMeta.sharedLaunch === 'object' && !Array.isArray(prep.sourceMeta.sharedLaunch))
                        ? prep.sourceMeta.sharedLaunch as Record<string, unknown>
                        : {};
                    const inheritedModes = resolveSharedRuntimeLaunchModes(prep.sourceMeta, srcLaunch);
                    const sharedLaunch: Record<string, unknown> = {
                        ...(typeof srcLaunch.project === 'string' && srcLaunch.project.trim() ? { project: srcLaunch.project.trim() } : {}),
                        ...(typeof srcLaunch.worktreeSubdir === 'string' && srcLaunch.worktreeSubdir.trim() ? { worktreeSubdir: srcLaunch.worktreeSubdir.trim() } : {}),
                        ...(inheritedModes.modelMode ? { modelMode: inheritedModes.modelMode } : {}),
                        ...(inheritedModes.effortLevel ? { effortLevel: inheritedModes.effortLevel } : {}),
                        ...(inheritedModes.permissionMode ? { permissionMode: inheritedModes.permissionMode } : {}),
                        ...(inheritedModes.fastMode ? { fastMode: true } : {}),
                    };
                    const metadata: Record<string, unknown> = {
                        flavor: prep.run.engine,
                        machineId: prep.run.machineId,
                        sharedDevice: true,
                        parentSessionId: sourceSessionId,
                        ...(body?.forkedFromMessageId ? { forkedFromMessageId: body.forkedFromMessageId } : {}),
                        ...(body?.isSideChat ? { isSideChat: true } : {}),
                        ...(newAgyConversationId ? { agyConversationId: newAgyConversationId } : {}),
                        ...(newCodexThreadId ? { codexThreadId: newCodexThreadId } : {}),
                        ...(newClaudeSessionId ? { claudeSessionId: newClaudeSessionId } : {}),
                        ...(Object.keys(sharedLaunch).length > 0 ? { sharedLaunch } : {}),
                    };
                    const ownerWrappedKey = new Uint8Array(await lmcAuth.wrapNewResourceKey(tx, actor.userId, key));
                    const session = await tx.session.create({
                        data: {
                            accountId: actor.userId,
                            tag: randomUUID(),
                            metadata: encryptResourceJson(key, metadata),
                            metadataVersion: 1,
                            dataEncryptionKey: ownerWrappedKey,
                            active: false,
                        },
                    });
                    await tx.lmcDeviceRun.create({
                        data: {
                            sessionId: session.id,
                            accountId: actor.userId,
                            machineId: prep.run.machineId,
                            hostOwnerId: access.machine.accountId,
                            engine: prep.run.engine,
                            requestId: randomUUID(),
                            launchId: randomUUID(),
                            policyVersion: access.version,
                        },
                    });
                    await tx.lmcAccessAudit.create({
                        data: {
                            actorId: actor.userId,
                            kind: 'session',
                            targetId: session.id,
                            action: 'device.session.fork',
                            after: { sourceSessionId, machineId: prep.run.machineId, engine: prep.run.engine, isSideChat: Boolean(body?.isSideChat) },
                        },
                    });
                    // Auto-grant collaboration strictly to full administrators & host owner (never co_admin).
                    const autoCollabActions = ['read', 'send', 'stop', 'approve', 'configure'];
                    const autoReadRecipients: string[] = [];
                    if (access.machine.accountId !== actor.userId) {
                        const candidates = await tx.account.findMany({
                            where: {
                                enabled: true,
                                id: { not: actor.userId },
                                OR: [{ role: 'admin' }, { id: access.machine.accountId }],
                            },
                            select: { id: true },
                        });
                        const envelopes: Array<{ accountId: string; keyEnvelope: Uint8Array<ArrayBuffer> }> = [];
                        for (const recipient of candidates) {
                            try {
                                const wrapped = await lmcAuth.rewrapResourceKey(
                                    tx,
                                    { accountId: actor.userId, ownerKey: ownerWrappedKey, keyMode: 'sealed' },
                                    recipient.id,
                                );
                                envelopes.push({ accountId: recipient.id, keyEnvelope: new Uint8Array(wrapped) });
                            } catch {
                                // Skip keyless recipients.
                            }
                        }
                        if (envelopes.length > 0) {
                            const policy = await tx.lmcResourcePolicy.create({
                                data: {
                                    kind: 'session',
                                    resourceId: session.id,
                                    ownerAccountId: actor.userId,
                                    version: 1,
                                    adminManaged: false,
                                },
                            });
                            for (const item of envelopes) {
                                await tx.lmcResourceGrant.create({
                                    data: {
                                        policyId: policy.id,
                                        accountId: item.accountId,
                                        actions: autoCollabActions,
                                        keyEnvelope: item.keyEnvelope,
                                    },
                                });
                                autoReadRecipients.push(item.accountId);
                            }
                        }
                    }
                    return { id: session.id, autoReadRecipients };
                } finally { key.fill(0); }
            });

            try {
                await dispatchSharedDeviceRun(created.id);
            } catch (error) {
                const cleaned = await cleanupFailedFreshSharedSession(created.id);
                if (!cleaned && created.autoReadRecipients.length > 0) {
                    const affected = Array.from(new Set([actor.userId, ...created.autoReadRecipients]));
                    sharingChanges.emit('change', { kind: 'session', resourceId: created.id, accountIds: affected });
                    notifySessionAccessChanged(created.id, created.autoReadRecipients);
                }
                throw error;
            }
            if (created.autoReadRecipients.length > 0) {
                const affected = Array.from(new Set([actor.userId, ...created.autoReadRecipients]));
                sharingChanges.emit('change', { kind: 'session', resourceId: created.id, accountIds: affected });
                notifySessionAccessChanged(created.id, created.autoReadRecipients);
            }
            return { type: 'success', sessionId: created.id };
        });
        const assertSpecialistServiceRuntimeAuthorized = async (
            runtime: { userId: string; extras?: Record<string, unknown> },
            sessionId: string,
        ) => {
            if (runtime.extras?.specialistChildWorker === true) {
                const scope = parseRuntimeScope(runtime.extras);
                if (!scope || scope.sessionId !== sessionId) throw new AccessError(403, 'specialist_session_revoked', '执行节点绑定不匹配');
                const { spec, run } = await requireLeadRun(scope, runtime.userId);
                const host = await db.machine.findUnique({ where: { id: scope.machineId },
                    select: { accountId: true, account: { select: { role: true, enabled: true } } } });
                if (!canUseChildMachine(host, scope.machineId, spec.ownerAccountId, run.executionSnapshot?.machineId)) {
                    throw new AccessError(403, 'child_machine_forbidden', '执行节点宿主机授权已失效');
                }
                return;
            }
            const runId = typeof runtime.extras?.specialistRunId === 'string' ? runtime.extras.specialistRunId : '';
            const specId = typeof runtime.extras?.specialistId === 'string' ? runtime.extras.specialistId : '';
            const tokenMachineId = typeof runtime.extras?.machineId === 'string' ? runtime.extras.machineId : '';
            const spec = specId ? specialistStore.getSpecialist(specId) : null;
            const run = runId ? specialistStore.getRun(runId) : null;
            if (
                !spec
                || !spec.enabled
                || !spec.serviceAccountId
                || spec.serviceAccountId !== runtime.userId
                || !run
                || run.specialistId !== spec.id
                || run.sessionId !== sessionId
            ) {
                throw new AccessError(403, 'specialist_session_revoked', '专员运行权限已失效');
            }
            const expectedMachineId = run.executionSnapshot?.machineId || run.machineId || spec.execution.machineId;
            if (!tokenMachineId || tokenMachineId !== expectedMachineId) {
                throw new AccessError(403, 'specialist_session_revoked', '专员宿主机绑定不匹配');
            }
            if (run.status === 'cancelled' || run.status === 'failed' || run.status === 'completed') {
                throw new AccessError(403, 'specialist_run_ended', '专员运行已结束');
            }
        };
        scope.post('/v1/lmc/runtime/:id/start', { bodyLimit: 8 * 1024 * 1024 }, async req => {
            const runtime = await identity(req.headers.authorization, 'session');
            const { id: sessionId } = idSchema.parse(req.params);
            if (runtime.extras?.sessionId !== sessionId) throw new AccessError(403, 'scope', '会话身份不匹配');
            const isSpecialistService = runtime.extras?.specialistService === true;
            const expectedMachineId = typeof runtime.extras?.machineId === 'string' ? runtime.extras.machineId : undefined;
            const rtScope = parseRuntimeScope(runtime.extras);
            const input = z.object({ metadata: z.string().max(1024 * 1024), agentState: z.string().nullable() }).strict().parse(req.body);
            if (isSpecialistService) {
                await assertSpecialistServiceRuntimeAuthorized(runtime, sessionId);
            }
            await accessTransaction(async tx => {
                if (!isSpecialistService) {
                    await authorizeDeviceRun(tx, sessionId, { expectedMachineId });
                    const runRow = await tx.lmcDeviceRun.findUnique({ where: { sessionId }, select: { state: true } });
                    if (runRow && runRow.state !== 'claimed' && runRow.state !== 'active') {
                        throw new AccessError(409, 'run_not_claimed', '当前运行状态不允许写入启动元数据');
                    }
                }
                const [existingSession, actorRow] = await Promise.all([
                    tx.session.findUnique({ where: { id: sessionId }, select: { accountId: true, metadata: true, dataEncryptionKey: true } }),
                    tx.account.findUnique({ where: { id: runtime.userId }, select: { role: true } }),
                ]);
                if (!existingSession || existingSession.accountId !== runtime.userId) {
                    throw new AccessError(403, 'specialist_session_revoked', '会话归属不匹配');
                }
                if (multiAccountEnabled()) {
                    const actorRole = (actorRow?.role as AccountRole) ?? 'member';
                    if (existingSession.dataEncryptionKey) {
                        await lmcAuth.withResourceKey(
                            tx,
                            { accountId: runtime.userId, ownerKey: existingSession.dataEncryptionKey, keyMode: 'sealed' },
                            key => {
                                let storedMeta: Record<string, unknown> | null = null;
                                try {
                                    const parsedStored = decryptResourceJson(key, existingSession.metadata);
                                    if (parsedStored && typeof parsedStored === 'object' && !Array.isArray(parsedStored)) {
                                        storedMeta = parsedStored as Record<string, unknown>;
                                    }
                                } catch {
                                    storedMeta = null;
                                }
                                let nextMeta: Record<string, unknown>;
                                try {
                                    const parsedNext = decryptResourceJson(key, input.metadata);
                                    if (!parsedNext || typeof parsedNext !== 'object' || Array.isArray(parsedNext)) {
                                        throw new AccessError(400, 'invalid_message', '会话元数据格式无效');
                                    }
                                    nextMeta = parsedNext as Record<string, unknown>;
                                } catch (e) {
                                    if (e instanceof AccessError) throw e;
                                    throw new AccessError(400, 'invalid_message', '会话元数据解密失败，无法校验会话安全策略');
                                }
                                assertBotScopeNotMutated({ storedMeta, nextMeta });
                                assertOrchestrationRoleNotForged({ actorRole, storedMeta, nextMeta });
                            },
                        );
                    } else if (rtScope?.botMode === 'group') {
                        throw new AccessError(403, 'bot_scope_immutable', '群聊机器人会话缺少加密上下文，已拒绝覆盖元数据');
                    }
                }
                await tx.session.update({ where: { id: sessionId }, data: { metadata: input.metadata, metadataVersion: { increment: 1 }, agentState: input.agentState, agentStateVersion: { increment: 1 }, active: true, lastActiveAt: new Date() } });
                if (!isSpecialistService) {
                    await tx.lmcDeviceRun.update({ where: { sessionId }, data: { state: 'active' } });
                }
            });
            void notifySharedSession(runtime.userId, sessionId);
            const session = await readableSession(runtime.userId, sessionId, runtime.kind, { includeIdentity: true });
            return { session: sessionResponse(session!) };
        });
        scope.post('/v1/lmc/runtime/:id/authorize', async req => {
            const runtime = await identity(req.headers.authorization, 'session');
            const { id: sessionId } = idSchema.parse(req.params);
            if (runtime.extras?.sessionId !== sessionId) throw new AccessError(403, 'scope', '会话身份不匹配');
            if (runtime.extras?.specialistService === true) {
                await assertSpecialistServiceRuntimeAuthorized(runtime, sessionId);
                return { allowed: true };
            }
            const expectedMachineId = typeof runtime.extras?.machineId === 'string' ? runtime.extras.machineId : undefined;
            await accessTransaction(tx => authorizeDeviceRun(tx, sessionId, { expectedMachineId, allowGraceDrain: true }));
            return { allowed: true };
        });
        // Authoritative server-side transfer provenance for Member -> Host return resumes.
        scope.get('/v1/lmc/sessions/:id/transfer-provenance', async req => {
            const header = req.headers.authorization;
            const verified = await lmcAuth.verifyToken(header?.replace(/^Bearer /, '') ?? '');
            if (!verified || (verified.kind !== 'device' && verified.kind !== 'session')) {
                throw new AccessError(401, 'identity_required', '登录身份不匹配');
            }
            const { id: sessionId } = idSchema.parse(req.params);
            if (verified.kind === 'session' && verified.extras?.sessionId !== sessionId) {
                throw new AccessError(403, 'scope', '会话身份不匹配');
            }
            const session = await db.session.findUnique({ where: { id: sessionId }, select: { accountId: true } });
            if (!session || session.accountId !== verified.userId) {
                throw new AccessError(404, 'not_found', '会话不存在');
            }
            const provenance = transferProvenanceStore.getForTarget(sessionId, verified.userId);
            return { provenance };
        });

        // Admin-only Member Cross-Machine Migration:
        // Streams isolated SSH keys + LAN devices, local workspace files, and 3-engine native sessions
        // in-memory from Source Daemon -> Target Daemon (zero server disk persistence),
        // transfers machine/CLI grants, and rebinds all member device runs & session metadata.
        scope.post('/v1/lmc/accounts/:id/migrate-machine', { bodyLimit: 16 * 1024 }, async req => {
            const actor = await identity(req.headers.authorization, 'web');
            const { id: targetAccountId } = idSchema.parse(req.params);
            const body = z.object({
                sourceMachineId: z.string().regex(/^[\w-]{1,191}$/),
                targetMachineId: z.string().regex(/^[\w-]{1,191}$/),
                includeSsh: z.boolean().optional().default(true),
                includeWorkspace: z.boolean().optional().default(true),
                includeSessions: z.boolean().optional().default(true),
                revokeSourceMachine: z.boolean().optional().default(true),
            }).strict().parse(req.body);

            if (body.sourceMachineId === body.targetMachineId) {
                throw new AccessError(400, 'invalid_input', '源机器与目标机器不能相同');
            }

            const [actorAccount, targetAccount, sourceMachine, targetMachine, existingRuns, sourcePolicy] = await Promise.all([
                db.account.findUnique({ where: { id: actor.userId }, select: { id: true, role: true, enabled: true } }),
                db.account.findUnique({ where: { id: targetAccountId }, select: { id: true, username: true, enabled: true } }),
                db.machine.findUnique({ where: { id: body.sourceMachineId }, select: { id: true, accountId: true, dataEncryptionKey: true } }),
                db.machine.findUnique({ where: { id: body.targetMachineId }, select: { id: true, accountId: true, dataEncryptionKey: true } }),
                db.lmcDeviceRun.findMany({
                    where: { accountId: targetAccountId, machineId: body.sourceMachineId },
                    select: { sessionId: true, engine: true },
                }),
                db.lmcResourcePolicy.findUnique({
                    where: { kind_resourceId: { kind: 'machine', resourceId: body.sourceMachineId } },
                    include: { grants: { where: { accountId: targetAccountId } } },
                }),
            ]);
            if (!actorAccount?.enabled) throw new AccessError(401, 'account_unavailable', '账号不可用');
            if (actorAccount.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            if (!targetAccount || !targetAccount.enabled) {
                throw new AccessError(404, 'not_found', '目标成员不存在或已停用');
            }
            if (!sourceMachine?.dataEncryptionKey || !targetMachine?.dataEncryptionKey) {
                throw new AccessError(400, 'invalid_machine', '源机器或目标机器不存在，或密钥版本不支持共享迁移');
            }
            if (targetMachine.accountId === targetAccountId) {
                throw new AccessError(400, 'invalid_machine', '目标机器本身属于该账号，无需以共享成员方式迁移');
            }
            const srcMachineRef = { id: sourceMachine.id, accountId: sourceMachine.accountId, dataEncryptionKey: sourceMachine.dataEncryptionKey };
            const dstMachineRef = { id: targetMachine.id, accountId: targetMachine.accountId, dataEncryptionKey: targetMachine.dataEncryptionKey };

            const sourceSocket = await sharedMachineTarget(srcMachineRef.accountId, srcMachineRef.id);
            const targetSocket = await sharedMachineTarget(dstMachineRef.accountId, dstMachineRef.id);

            const callMachineMigrateRpc = async (
                machine: { id: string; accountId: string; dataEncryptionKey: Uint8Array },
                socket: Awaited<ReturnType<typeof sharedMachineTarget>>,
                payload: Record<string, unknown>,
                timeoutMs = 45_000,
            ): Promise<Record<string, unknown>> => {
                const encryptedParams = await db.$transaction(tx => lmcAuth.withResourceKey(
                    tx,
                    { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey, keyMode: 'sealed' },
                    key => encryptResourceJson(key, payload),
                ));
                let raw: unknown;
                try {
                    raw = await socket.timeout(timeoutMs).emitWithAck('rpc-request', {
                        method: `${machine.id}:shared-member-migrate`,
                        params: encryptedParams,
                    });
                } catch {
                    throw new AccessError(504, 'migrate_rpc_timeout', `设备 ${machine.id.slice(0, 8)} 响应超时，请确认两台机器均在线`);
                }
                if (typeof raw !== 'string') {
                    throw new AccessError(409, 'agent_upgrade_required', '源机器或目标机器的 Agent 版本较旧，请先升级至最新版 Agent 后再执行换机迁移');
                }
                const decoded = await db.$transaction(tx => lmcAuth.withResourceKey(
                    tx,
                    { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey, keyMode: 'sealed' },
                    key => decryptResourceJson(key, raw),
                )) as Record<string, unknown> | null;
                if (!decoded || typeof decoded !== 'object') {
                    throw new AccessError(502, 'migrate_rpc_invalid', '设备返回了无效的迁移响应');
                }
                if (typeof decoded.error === 'string' && decoded.ok !== true) {
                    const msg = decoded.error.includes('not found') || decoded.error.includes('Unsupported')
                        ? '源机器或目标机器的 Agent 版本较旧，请先升级至最新版 Agent 后再执行换机迁移'
                        : decoded.error;
                    throw new AccessError(409, 'migrate_rpc_error', msg);
                }
                return decoded;
            };

            const remapWorkspacePath = (
                oldPath: unknown,
                sourceUserRoot: string,
                targetUserRoot: string,
                targetPlatform: string,
            ): string => {
                const targetSep = targetPlatform === 'win32' ? '\\' : '/';
                const targetBase = targetUserRoot.replace(/[\\/]+$/, '');
                const defaultTarget = `${targetBase}${targetSep}default`;
                if (typeof oldPath !== 'string' || !oldPath.trim()) return defaultTarget;
                const normOld = oldPath.replace(/\\/g, '/').replace(/\/+$/, '');
                const normSrc = sourceUserRoot.replace(/\\/g, '/').replace(/\/+$/, '');
                if (!normSrc) return defaultTarget;
                if (normOld.toLowerCase() === normSrc.toLowerCase()) return targetUserRoot;
                if (normOld.toLowerCase().startsWith(`${normSrc.toLowerCase()}/`)) {
                    const suffix = normOld.slice(normSrc.length + 1);
                    return `${targetBase}${targetSep}${suffix.split('/').join(targetSep)}`;
                }
                return defaultTarget;
            };

            const rawSourceActions = Array.isArray(sourcePolicy?.grants[0]?.actions)
                ? (sourcePolicy!.grants[0].actions as unknown[]).filter((a): a is string => typeof a === 'string')
                : [];
            if (rawSourceActions.length === 0 || !rawSourceActions.includes('read')) {
                throw new AccessError(400, 'invalid_grants', '该成员在源机器上暂无有效授权，无法执行换机迁移');
            }
            const grantedActions = Array.from(new Set(rawSourceActions));

            // Immediately retire source runs in DB before exporting so late runner heartbeats/authorizes fail closed.
            if (body.includeSessions && existingRuns.length > 0) {
                await db.lmcDeviceRun.updateMany({
                    where: { accountId: targetAccountId, machineId: sourceMachine.id },
                    data: { state: 'inactive', launchId: randomUUID() },
                });
            }

            // Step 1: Export bundle on source daemon and stream chunks directly to target daemon in memory
            let exportId: string | null = null;
            let importId: string | null = null;
            let commitResult: Record<string, unknown>;
            const targetRuntimeUsername = memberPolicyStore.resolveRuntimeUsername(targetAccount.id, targetAccount.username);
            try {
                const exportStart = await callMachineMigrateRpc(srcMachineRef, sourceSocket, {
                    action: 'export-start',
                    accountId: targetAccount.id,
                    ...(targetRuntimeUsername ? { accountUsername: targetRuntimeUsername } : {}),
                    includeSsh: body.includeSsh,
                    includeWorkspace: body.includeWorkspace,
                    includeSessions: body.includeSessions,
                    activeSessionIds: existingRuns.map((r) => r.sessionId),
                }, 60_000);

                exportId = typeof exportStart.exportId === 'string' ? exportStart.exportId : null;
                const totalChunks = typeof exportStart.totalChunks === 'number' ? exportStart.totalChunks : 0;
                const sha256 = typeof exportStart.sha256 === 'string' ? exportStart.sha256 : '';
                if (!exportId || totalChunks < 1 || !sha256) {
                    throw new AccessError(502, 'migrate_rpc_invalid', '源机器未返回有效的迁移包信息');
                }

                const importStart = await callMachineMigrateRpc(dstMachineRef, targetSocket, {
                    action: 'import-start',
                    accountId: targetAccount.id,
                    ...(targetRuntimeUsername ? { accountUsername: targetRuntimeUsername } : {}),
                    totalChunks,
                    sha256,
                }, 30_000);
                importId = typeof importStart.importId === 'string' ? importStart.importId : null;
                if (!importId) {
                    throw new AccessError(502, 'migrate_rpc_invalid', '目标机器未返回有效的导入会话 ID');
                }

                for (let idx = 0; idx < totalChunks; idx += 1) {
                    const chunkRes = await callMachineMigrateRpc(srcMachineRef, sourceSocket, {
                        action: 'export-chunk',
                        exportId,
                        index: idx,
                    }, 30_000);
                    if (typeof chunkRes.data !== 'string') {
                        throw new AccessError(502, 'migrate_rpc_invalid', `源机器第 ${idx + 1}/${totalChunks} 分片读取失败`);
                    }
                    await callMachineMigrateRpc(dstMachineRef, targetSocket, {
                        action: 'import-chunk',
                        importId,
                        index: idx,
                        data: chunkRes.data,
                    }, 30_000);
                }
                // Source auto-clears exportId after last chunk
                exportId = null;

                commitResult = await callMachineMigrateRpc(dstMachineRef, targetSocket, {
                    action: 'import-commit',
                    importId,
                }, 60_000);
                importId = null;
            } catch (err) {
                if (exportId) {
                    void callMachineMigrateRpc(srcMachineRef, sourceSocket, { action: 'export-abort', exportId }, 5_000).catch(() => {});
                }
                if (importId) {
                    void callMachineMigrateRpc(dstMachineRef, targetSocket, { action: 'import-abort', importId }, 5_000).catch(() => {});
                }
                throw err;
            }

            const sourceUserRoot = typeof commitResult.sourceUserRoot === 'string' ? commitResult.sourceUserRoot : '';
            const targetUserRoot = typeof commitResult.targetUserRoot === 'string' ? commitResult.targetUserRoot : '';
            const targetHostName = typeof commitResult.targetHostName === 'string' ? commitResult.targetHostName : '';
            const targetPlatform = typeof commitResult.targetPlatform === 'string' ? commitResult.targetPlatform : 'darwin';

            // Step 2: Atomically transfer machine grants and rebind member sessions & device runs
            const affectedSessionIds: string[] = [];
            let reboundSessions = 0;

            await accessTransaction(async tx => {
                // 2a. Upsert Target Machine policy + grant (preserving unaffected members' policyVersion)
                const existingTargetPolicy = await tx.lmcResourcePolicy.findUnique({
                    where: { kind_resourceId: { kind: 'machine', resourceId: targetMachine.id } },
                });
                const updatedTargetPolicy = await tx.lmcResourcePolicy.upsert({
                    where: { kind_resourceId: { kind: 'machine', resourceId: targetMachine.id } },
                    create: { kind: 'machine', resourceId: targetMachine.id, ownerAccountId: targetMachine.accountId, version: 1, adminManaged: false },
                    update: { version: { increment: 1 } },
                });
                if (existingTargetPolicy && existingTargetPolicy.version > 0) {
                    await tx.lmcDeviceRun.updateMany({
                        where: {
                            machineId: targetMachine.id,
                            hostOwnerId: targetMachine.accountId,
                            accountId: { not: targetAccountId },
                            policyVersion: existingTargetPolicy.version,
                        },
                        data: { policyVersion: updatedTargetPolicy.version },
                    });
                }
                await tx.lmcResourceGrant.upsert({
                    where: { policyId_accountId: { policyId: updatedTargetPolicy.id, accountId: targetAccountId } },
                    create: { policyId: updatedTargetPolicy.id, accountId: targetAccountId, actions: grantedActions },
                    update: { actions: grantedActions },
                });

                // 2b. Optionally revoke Source Machine grant (preserving other members' policyVersion)
                if (body.revokeSourceMachine) {
                    const existingSrcPolicy = await tx.lmcResourcePolicy.findUnique({
                        where: { kind_resourceId: { kind: 'machine', resourceId: sourceMachine.id } },
                    });
                    if (existingSrcPolicy) {
                        const updatedSrcPolicy = await tx.lmcResourcePolicy.update({
                            where: { id: existingSrcPolicy.id },
                            data: { version: { increment: 1 } },
                        });
                        await tx.lmcDeviceRun.updateMany({
                            where: {
                                machineId: sourceMachine.id,
                                hostOwnerId: sourceMachine.accountId,
                                accountId: { not: targetAccountId },
                                policyVersion: existingSrcPolicy.version,
                            },
                            data: { policyVersion: updatedSrcPolicy.version },
                        });
                        await tx.lmcResourceGrant.deleteMany({
                            where: { policyId: existingSrcPolicy.id, accountId: targetAccountId },
                        });
                    }
                }

                // 2c. Rebind all member device runs & session metadata from Source -> Target
                if (body.includeSessions && existingRuns.length > 0) {
                    for (const run of existingRuns) {
                        const session = await tx.session.findUnique({
                            where: { id: run.sessionId },
                            select: { id: true, accountId: true, metadata: true, metadataVersion: true, dataEncryptionKey: true },
                        });
                        if (!session || session.accountId !== targetAccountId) continue;

                        await tx.lmcDeviceRun.update({
                            where: { sessionId: run.sessionId },
                            data: {
                                machineId: targetMachine.id,
                                hostOwnerId: targetMachine.accountId,
                                policyVersion: updatedTargetPolicy.version,
                                state: 'inactive',
                                launchId: randomUUID(),
                            },
                        });

                        if (session.dataEncryptionKey) {
                            await lmcAuth.withResourceKey(
                                tx,
                                { accountId: session.accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                                async key => {
                                    let metaObj: Record<string, unknown> = {};
                                    try {
                                        const dec = decryptResourceJson(key, session.metadata);
                                        if (dec && typeof dec === 'object' && !Array.isArray(dec)) {
                                            metaObj = dec as Record<string, unknown>;
                                        }
                                    } catch {}
                                    const remappedPath = remapWorkspacePath(metaObj.path, sourceUserRoot, targetUserRoot, targetPlatform);
                                    const nextMeta: Record<string, unknown> = {
                                        ...metaObj,
                                        machineId: targetMachine.id,
                                        ...(targetHostName ? { host: targetHostName } : {}),
                                        path: remappedPath,
                                    };
                                    const encryptedMeta = encryptResourceJson(key, nextMeta);
                                    const cas = await tx.session.updateMany({
                                        where: { id: session.id, metadataVersion: session.metadataVersion },
                                        data: {
                                            metadata: encryptedMeta,
                                            metadataVersion: session.metadataVersion + 1,
                                            active: false,
                                        },
                                    });
                                    if (cas.count === 0) {
                                        await tx.session.update({
                                            where: { id: session.id },
                                            data: {
                                                metadata: encryptedMeta,
                                                metadataVersion: { increment: 1 },
                                                active: false,
                                            },
                                        });
                                    }
                                },
                            );
                        }
                        reboundSessions += 1;
                        affectedSessionIds.push(session.id);
                    }
                }

                await tx.lmcAccessAudit.create({
                    data: {
                        actorId: actor.userId,
                        targetId: targetAccountId,
                        kind: 'account',
                        action: 'account.machine.migrate',
                        after: {
                            sourceMachineId: sourceMachine.id,
                            targetMachineId: targetMachine.id,
                            grantedActions,
                            revokedSource: body.revokeSourceMachine,
                            reboundSessions,
                            imported: (commitResult.imported ?? {}) as Prisma.InputJsonValue,
                        },
                    },
                });
            });

            sharingChanges.emit('change', {
                kind: 'machine',
                resourceId: targetMachine.id,
                accountIds: [actor.userId, targetAccountId, targetMachine.accountId, sourceMachine.accountId],
            });
            notifyAccountAccessChanged([actor.userId, targetAccountId, targetMachine.accountId, sourceMachine.accountId]);
            for (const sid of affectedSessionIds) {
                void notifySharedSession(targetAccountId, sid);
                notifySessionAccessChanged(sid, [targetAccountId, actor.userId]);
            }

            return {
                ok: true,
                accountId: targetAccountId,
                sourceMachineId: sourceMachine.id,
                targetMachineId: targetMachine.id,
                grantedActions,
                revokedSource: body.revokeSourceMachine,
                reboundSessions,
                imported: commitResult.imported ?? {},
                warnings: Array.isArray(commitResult.warnings) ? commitResult.warnings : [],
            };
        });

        // Cross-host same-account session transcript reader for `read_session_transcript` / `recall_interactive_block`.
        // The only delegated read is the active dispatcher's unlocked source, rechecked on each page.
        scope.get('/v1/lmc/sessions/:id/transcript', async req => {
            const actor = await identity(req.headers.authorization, ['device', 'session']);
            const { id: targetSessionId } = z.object({ id: z.string().regex(/^[\w-]{1,191}$/) }).parse(req.params);
            const query = z.object({
                limit: z.coerce.number().int().min(1).max(200).optional(),
                before_seq: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
            }).parse(req.query ?? {});
            const limit = query.limit ?? 60;
            const beforeSeq = query.before_seq ?? 2_147_483_647;

            return accessTransaction(async tx => {
                const target = await tx.session.findUnique({
                    where: { id: targetSessionId },
                    select: { id: true, accountId: true, tag: true, dataEncryptionKey: true, metadata: true,
                        account: { select: { enabled: true, username: true } } },
                });
                const readerScope = actor.kind === 'session' ? parseRuntimeScope(actor.extras) : null;
                const delegated = target && target.accountId !== actor.userId;
                if (!target || (delegated && (!target.account.enabled || target.account.username?.startsWith('__specialist__')
                    || memberPolicyStore.isApprovalPending(target.accountId)
                    || sourceReader(actor.userId, readerScope, targetSessionId) !== target.accountId))) {
                    throw new AccessError(404, 'session_not_found', '目标会话不存在或不属于当前账号');
                }
                if (isConfidentialSessionTag(target.tag) && (!readerScope || readerScope.sessionId !== target.id)) {
                    throw new AccessError(403, 'confidential_transcript_isolated', '机密专属会话仅限本会话访问，禁止跨会话读取');
                }
                if (!target.dataEncryptionKey) {
                    throw new AccessError(409, 'transcript_unsealed', '目标会话未托管跨机密钥，无法跨宿主机读取');
                }
                const rows = await tx.sessionMessage.findMany({
                    where: { sessionId: target.id, seq: { lt: beforeSeq } },
                    orderBy: { seq: 'desc' },
                    take: limit + 1,
                    select: { seq: true, content: true },
                });
                const hasMore = rows.length > limit;
                const page = hasMore ? rows.slice(0, limit) : rows;
                const entries = await lmcAuth.withResourceKey(
                    tx,
                    { accountId: target.accountId, ownerKey: target.dataEncryptionKey, keyMode: 'sealed' },
                    async (key) => {
                        if (delegated) {
                            const allowed = await readableSource(target.tag, decryptResourceJson(key, target.metadata));
                            if (!allowed || sourceReader(actor.userId, readerScope, target.id) !== target.accountId) {
                                throw new AccessError(403, 'source_unavailable', '来源会话不可读取');
                            }
                        }
                        const out: Array<{ seq: number; body: unknown }> = [];
                        for (const row of page) {
                            const content = row.content as { t?: unknown; c?: unknown } | null;
                            if (!content || content.t !== 'encrypted' || typeof content.c !== 'string') continue;
                            try {
                                out.push({ seq: row.seq, body: decryptResourceJson(key, content.c) });
                            } catch {
                                // Skip frames that fail integrity check.
                            }
                        }
                        return out;
                    },
                );
                return { entries, hasMore };
            });
        });
    });
}
