import { createInFlightAdmission } from '@/app/api/bodyLimits';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { AccessError, SHARED_MACHINE_ENGINES, type AccountRole } from './policy';
import {
    clusterStore,
    CLUSTER_POOL_ID_RE,
    ClusterMachineTagsSchema,
    ClusterPoolCreateSchema,
    ClusterPoolUpdateSchema,
    ClusterSettingsPatchSchema,
    DEFAULT_CLUSTER_POOL_ID,
    MACHINE_CLUSTER_MODES,
    type ClusterPoolView,
} from './clusterStore';
import { resolveAccountClusterPoolId, resolveAccountClusterPoolIds } from './clusterPools';
import {
    clusterBreakers,
    breakerKeyForSignal,
    CLUSTER_HEALTH_SIGNAL_KINDS,
    engineBreakerKey,
    machineBreakerKey,
    summarizeHardwareHeadroom,
    type ClusterEngine,
} from './clusterScheduler';
import {
    cleanupStaleClusterVaults,
    ClusterSyncPushBodySchema,
    pullClusterSyncChunks,
    pushClusterSyncChunk,
    SAFE_SESSION_ID,
} from './clusterSessionSync';
import { loadClusterNodes, rebalanceClusterRun, resolveClusterAllowedEngines, type ClusterNode } from './clusterRuntime';
import { createClusterRun } from './clusterDispatch';
import { dispatchSharedDeviceRun, patchSharedSessionRefreshMetadata } from './deviceRuns';
import { listKnownDepartments, resolveAccountDepartments } from './dingtalk/departments';
import { memberPolicyStore, type PolicySessionRole } from './memberPolicies';
import { parseBearerAuthorization } from './pendingApproval';
import { parseRuntimeScope } from './runtimeScope';
import { notifyAccountAccessChanged } from './sessionNotifications';
import {
    drainRevokedMachineSessions,
    hasNonEmptyDrainSummary,
    migrateSharedDeviceSession,
    type MachineRevocationDrainSummary,
    type MachineRevocationScope,
} from './sessionDrain';

/**
 * v2.9.0 compute-cluster HTTP API. Fail-closed: every route re-derives identity and role from the
 * server-side token; pending-approval accounts are refused here as well as by the global guard.
 */

type TokenKind = 'web' | 'device' | 'session';
const idParams = z.object({ id: z.string().regex(/^[\w-]{1,191}$/) }).strict();
const sessionParams = z.object({ sessionId: z.string().regex(SAFE_SESSION_ID) }).strict();
const engineSchema = z.enum(SHARED_MACHINE_ENGINES);

const ClusterModeBodySchema = z.object({ mode: z.enum(MACHINE_CLUSTER_MODES) }).strict();
const ClusterTagsBodySchema = z.object({ tags: ClusterMachineTagsSchema }).strict();
const BreakerResetBodySchema = z.object({ key: z.string().min(1).max(512).optional() }).strict();
const HealthSignalBodySchema = z.object({
    kind: z.enum(CLUSTER_HEALTH_SIGNAL_KINDS as unknown as [string, ...string[]]),
    machineId: z.string().regex(/^[\w-]{1,191}$/),
    engine: engineSchema.optional(),
    poolId: z.string().regex(/^[A-Za-z0-9._-]{1,191}$/).optional(),
    scope: z.enum(['machine', 'engine', 'pool']).optional(),
}).strict();
const ClusterRunBodySchema = z.object({
    requestId: z.string().uuid(),
    engine: engineSchema,
    title: z.string().max(200).optional(),
    project: z.string().max(128).optional(),
    modelMode: z.string().max(128).optional(),
    effortLevel: z.string().max(64).optional(),
    permissionMode: z.string().max(64).optional(),
    fastMode: z.boolean().optional(),
    hubSessionId: z.string().regex(/^[\w-]{1,191}$/).optional(),
    preferredMachineId: z.string().regex(/^[\w-]{1,191}$/).optional(),
    requiredTags: ClusterMachineTagsSchema.optional(),
    preferredTags: ClusterMachineTagsSchema.optional(),
}).strict();
const RebalanceBodySchema = z.object({ targetMachineId: z.string().regex(/^[\w-]{1,191}$/).optional() }).strict();
const poolParams = z.object({ poolId: z.string().regex(CLUSTER_POOL_ID_RE) }).strict();
const machineParams = z.object({ machineId: z.string().regex(/^[\w-]{1,191}$/) }).strict();
const MachinePoolBodySchema = z.object({ poolId: z.string().regex(CLUSTER_POOL_ID_RE) }).strict();

export interface ClusterPoolEngineMetrics {
    readyNodes: number;
    distinctSubscriptionPools: number;
    egressLabels: string[];
    avgFiveHourRemainingPct: number | null;
    avgSevenDayRemainingPct: number | null;
    minFiveHourRemainingPct: number | null;
    minSevenDayRemainingPct: number | null;
    trippedNodes: number;
}

export interface ClusterPoolHardwareSummary {
    avgMemoryAvailablePct: number | null;
    avgCpuUsagePct: number | null;
    tightNodes: number;
    busyNodes: number;
}

export type ClusterPoolHealthStatus = 'healthy' | 'degraded' | 'offline' | 'empty';

export interface ClusterPoolOverview extends ClusterPoolView {
    /** Machines assigned to the pool, in `cluster` mode or not. */
    machineIds: string[];
    /** Of those, the ones currently in `cluster` mode. */
    clusterMachineCount: number;
    /** Enriched live metrics (present on overview & pools responses). */
    onlineNodeCount?: number;
    activeRuns?: number;
    memberCount?: number;
    departmentNames?: Array<{ deptId: string; name: string; path: string }>;
    engines?: Partial<Record<ClusterEngine, ClusterPoolEngineMetrics>>;
    hardware?: ClusterPoolHardwareSummary;
    activeBreakerCount?: number;
    health?: ClusterPoolHealthStatus;
}

/** Every pool (`default` first) with the machines assigned to it. */
export function buildClusterPoolOverviews(): ClusterPoolOverview[] {
    const modes = clusterStore.listMachineModes();
    const poolByMachine = clusterStore.listMachinePoolIds();
    const clusterIds = new Set(clusterStore.listClusterMachineIds());
    return clusterStore.listPools().map((pool) => {
        // `default` lists its cluster machines; a custom pool lists everything assigned to it.
        const machineIds = Object.keys(modes)
            .filter((id) => poolByMachine[id] === pool.id && (pool.id !== DEFAULT_CLUSTER_POOL_ID || clusterIds.has(id)))
            .sort();
        return { ...pool, machineIds, clusterMachineCount: machineIds.filter((id) => clusterIds.has(id)).length };
    });
}

/** Enriches base compute-pool overviews with live node health, distinct subscription slots, quota, hardware and member counts. */
export async function enrichClusterPoolOverviews(
    basePools: readonly ClusterPoolOverview[],
    nodes: readonly ClusterNode[],
    activeBreakerKeys: ReadonlySet<string>,
): Promise<ClusterPoolOverview[]> {
    const [knownDepartments, memberCountsByPool] = await Promise.all([
        listKnownDepartments().catch(() => []),
        (async () => {
            const counts = new Map<string, number>();
            if (typeof db.account?.findMany !== 'function') return counts;
            const accounts = await Promise.resolve(db.account.findMany({
                where: { enabled: true },
                select: { id: true, role: true },
                take: 1000,
            })).then((rows) => (Array.isArray(rows) ? rows : [])).catch(() => [] as Array<{ id: string; role: string }>);
            const nonAdmins = accounts.filter((a) => a.role !== 'admin');
            if (nonAdmins.length === 0) return counts;
            const departments = await resolveAccountDepartments(nonAdmins.map((a) => a.id)).catch(() => new Map());
            const poolIds = await resolveAccountClusterPoolIds(nonAdmins, departments);
            for (const poolId of poolIds.values()) {
                if (!poolId) continue;
                counts.set(poolId, (counts.get(poolId) ?? 0) + 1);
            }
            return counts;
        })(),
    ]);

    const deptById = new Map(knownDepartments.map((d) => [d.deptId, d]));
    const nodesByPool = new Map<string, ClusterNode[]>();
    for (const node of nodes) {
        const pid = node.clusterPoolId ?? DEFAULT_CLUSTER_POOL_ID;
        const list = nodesByPool.get(pid) ?? [];
        list.push(node);
        nodesByPool.set(pid, list);
    }

    const round1 = (val: number) => Math.round(val * 10) / 10;

    return basePools.map((pool) => {
        const poolNodes = nodesByPool.get(pool.id) ?? [];
        const onlineNodes = poolNodes.filter((n) => n.active);
        const activeRuns = poolNodes.reduce((sum, n) => sum + (n.activeRuns ?? 0), 0);

        let activeBreakerCount = 0;
        const countedBreakerKeys = new Set<string>();
        const countKey = (k: string) => {
            if (activeBreakerKeys.has(k) && !countedBreakerKeys.has(k)) {
                countedBreakerKeys.add(k);
                activeBreakerCount += 1;
            }
        };

        const engines: Partial<Record<ClusterEngine, ClusterPoolEngineMetrics>> = {};
        for (const eng of SHARED_MACHINE_ENGINES) {
            let readyNodes = 0;
            let trippedNodes = 0;
            const subPoolSlots = new Set<string>();
            const egressLabels = new Set<string>();
            const fiveHours: number[] = [];
            const sevenDays: number[] = [];
            const seenQuotaSlots = new Set<string>();

            for (const node of poolNodes) {
                const mKey = machineBreakerKey(node.machineId);
                const eKey = engineBreakerKey(node.machineId, eng);
                const subPoolId = node.pools[eng]?.poolId;
                const pKey = subPoolId ? `pool:${eng}:${subPoolId}` : null;
                countKey(mKey);
                countKey(eKey);
                if (pKey) countKey(pKey);

                const tripped = activeBreakerKeys.has(mKey) || activeBreakerKeys.has(eKey) || (pKey ? activeBreakerKeys.has(pKey) : false);
                if (tripped && node.cliAvailability[eng]) trippedNodes += 1;
                if (!node.active || !node.cliAvailability[eng]) continue;

                const engEgress = node.egress?.engines[eng];
                const egressBlocked = engEgress?.status === 'unreachable' || engEgress?.status === 'region_restricted';
                if (!tripped && !egressBlocked) readyNodes += 1;

                const slotKey = subPoolId ?? `host:${node.machineId}`;
                subPoolSlots.add(slotKey);
                const egressLabel = engEgress?.label?.trim() || node.egress?.label?.trim();
                if (egressLabel) egressLabels.add(egressLabel);

                // Deduplicate quota averages per distinct subscription slot so 2 nodes on 1 card don't double-weight.
                if (!seenQuotaSlots.has(slotKey)) {
                    seenQuotaSlots.add(slotKey);
                    const q = node.pools[eng];
                    if (typeof q?.fiveHourRemainingPct === 'number' && Number.isFinite(q.fiveHourRemainingPct)) {
                        fiveHours.push(q.fiveHourRemainingPct);
                    }
                    if (typeof q?.sevenDayRemainingPct === 'number' && Number.isFinite(q.sevenDayRemainingPct)) {
                        sevenDays.push(q.sevenDayRemainingPct);
                    }
                }
            }

            engines[eng] = {
                readyNodes,
                distinctSubscriptionPools: subPoolSlots.size,
                egressLabels: Array.from(egressLabels).sort(),
                avgFiveHourRemainingPct: fiveHours.length > 0 ? round1(fiveHours.reduce((a, b) => a + b, 0) / fiveHours.length) : null,
                avgSevenDayRemainingPct: sevenDays.length > 0 ? round1(sevenDays.reduce((a, b) => a + b, 0) / sevenDays.length) : null,
                minFiveHourRemainingPct: fiveHours.length > 0 ? round1(Math.min(...fiveHours)) : null,
                minSevenDayRemainingPct: sevenDays.length > 0 ? round1(Math.min(...sevenDays)) : null,
                trippedNodes,
            };
        }

        const memPcts: number[] = [];
        const cpuPcts: number[] = [];
        let tightNodes = 0;
        let busyNodes = 0;
        for (const node of onlineNodes) {
            const hw = summarizeHardwareHeadroom({ memory: node.memory, cpu: node.cpu });
            if (!hw) continue;
            memPcts.push(hw.memoryAvailablePct);
            if (hw.cpuUsagePct !== null) cpuPcts.push(hw.cpuUsagePct);
            if (hw.status === 'tight') tightNodes += 1;
            else if (hw.status === 'busy') busyNodes += 1;
        }
        const hardware: ClusterPoolHardwareSummary = {
            avgMemoryAvailablePct: memPcts.length > 0 ? round1(memPcts.reduce((a, b) => a + b, 0) / memPcts.length) : null,
            avgCpuUsagePct: cpuPcts.length > 0 ? round1(cpuPcts.reduce((a, b) => a + b, 0) / cpuPcts.length) : null,
            tightNodes,
            busyNodes,
        };

        const health: ClusterPoolHealthStatus = poolNodes.length === 0
            ? 'empty'
            : onlineNodes.length === 0
                ? 'offline'
                : (activeBreakerCount > 0 || tightNodes > 0 || onlineNodes.length < poolNodes.length)
                    ? 'degraded'
                    : 'healthy';

        const departmentNames = pool.departmentIds.map((deptId) => {
            const row = deptById.get(deptId);
            return { deptId, name: row?.name ?? deptId, path: row?.path ?? deptId };
        });

        return {
            ...pool,
            onlineNodeCount: onlineNodes.length,
            activeRuns,
            memberCount: memberCountsByPool.get(pool.id) ?? 0,
            departmentNames,
            engines,
            hardware,
            activeBreakerCount,
            health,
        };
    });
}

const PullQuerySchema = z.object({ sinceSeq: z.coerce.number().int().nonnegative().max(1_000_000).optional() }).strict();

export function registerClusterRoutes(app: FastifyInstance, deps: { enabled: () => boolean; origin: string }) {
    const vaultCleanupTimer = setInterval(() => {
        try {
            cleanupStaleClusterVaults();
        } catch {
            // Best-effort periodic cleanup.
        }
    }, 6 * 3_600_000);
    vaultCleanupTimer.unref?.();
    app.addHook('onClose', async () => {
        clearInterval(vaultCleanupTimer);
    });

    app.register(async scope => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (!deps.enabled()) return reply.code(404).send({ error: '多账号功能尚未启用' });
            if (req.headers.origin && req.headers.origin !== deps.origin) return reply.code(403).send({ error: '请求来源无效' });
        });
        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                const extra = (error as AccessError & { currentLeaseEpoch?: number }).currentLeaseEpoch;
                return reply.code(error.status).send({
                    error: error.message,
                    code: error.code,
                    ...(error.details ?? {}),
                    ...(typeof extra === 'number' ? { currentLeaseEpoch: extra } : {}),
                });
            }
            if (error instanceof z.ZodError) return reply.code(400).send({ error: '输入无效', code: 'invalid_input' });
            if ((error as { statusCode?: number }).statusCode === 413) return reply.code(413).send({ error: '请求体过大', code: 'payload_too_large' });
            return reply.code(500).send({ error: '算力集群操作未完成，请稍后重试' });
        });

        /** Resolves token identity + live account; refuses disabled, pending-approval, and group-bot session tokens. */
        const identity = async (header: string | undefined, kinds: readonly TokenKind[]) => {
            const parsed = parseBearerAuthorization(header);
            const verified = parsed.token ? await lmcAuth.verifyToken(parsed.token) : null;
            if (!verified || !kinds.includes(verified.kind as TokenKind)) {
                throw new AccessError(401, 'identity_required', '登录身份不匹配');
            }
            if (verified.kind === 'session') {
                const rtScope = parseRuntimeScope(verified.extras);
                if (!rtScope || rtScope.botMode === 'group') {
                    throw new AccessError(403, 'session_scope_forbidden', '当前会话凭据不可访问算力集群接口');
                }
            }
            const account = await db.account.findUnique({ where: { id: verified.userId }, select: { id: true, enabled: true, role: true } });
            if (!account?.enabled) throw new AccessError(403, 'account_disabled', '当前账号已停用');
            if (account.role !== 'admin' && memberPolicyStore.isApprovalPending(account.id)) {
                throw new AccessError(403, 'pending_approval', '账号待管理员分配权限，暂不可用');
            }
            return { userId: account.id, role: account.role as AccountRole, kind: verified.kind as TokenKind, extras: verified.extras };
        };
        const requireAdmin = (role: AccountRole) => {
            if (role !== 'admin') throw new AccessError(403, 'admin_required', '仅管理员可执行此操作');
        };

        scope.get('/v1/lmc/cluster/overview', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device']);
            const isManager = actor.role === 'admin' || actor.role === 'co_admin';
            // v2.10.50: managers see every pool; a member only ever sees the nodes of their own pool.
            const memberPoolId = isManager ? null : await resolveAccountClusterPoolId(actor.userId, actor.role);
            const nodes = await loadClusterNodes({ poolId: memberPoolId });
            const allowedEngines = await resolveClusterAllowedEngines(actor.userId);
            const online = nodes.filter((n) => n.active);
            const activeBreakerKeys = clusterBreakers.activeKeys();
            const availableEngines = SHARED_MACHINE_ENGINES.filter((eng) => online.some((n) => {
                if (!n.cliAvailability[eng]) return false;
                if (activeBreakerKeys.has(machineBreakerKey(n.machineId))) return false;
                if (activeBreakerKeys.has(engineBreakerKey(n.machineId, eng))) return false;
                const egressStatus = n.egress?.engines[eng]?.status;
                if (egressStatus === 'unreachable' || egressStatus === 'region_restricted') return false;
                return true;
            }));
            if (actor.role === 'admin' || actor.role === 'co_admin') {
                const enrichedPools = await enrichClusterPoolOverviews(buildClusterPoolOverviews(), nodes, activeBreakerKeys);
                const poolNameById = new Map(enrichedPools.map((p) => [p.id, p.name]));
                return {
                    role: 'admin' as const,
                    settings: clusterStore.getSettings(),
                    breakers: clusterBreakers.list(),
                    allowedEngines,
                    onlineNodeCount: online.length,
                    totalNodeCount: nodes.length,
                    availableEngines,
                    pools: enrichedPools,
                    nodes: nodes.map((n) => {
                        const nodePoolId = n.clusterPoolId ?? DEFAULT_CLUSTER_POOL_ID;
                        return {
                            machineId: n.machineId,
                            poolId: nodePoolId,
                            poolName: poolNameById.get(nodePoolId) ?? nodePoolId,
                            name: n.name,
                            platform: n.platform,
                            clusterMode: 'cluster' as const,
                            active: n.active,
                            lastActiveAt: n.lastActiveAt,
                            activeRuns: n.activeRuns,
                            cliAvailability: n.cliAvailability,
                            ...(n.concurrencyLimits ? { concurrencyLimits: n.concurrencyLimits } : {}),
                            ...(n.memory ? { memory: n.memory } : {}),
                            ...(n.cpu ? { cpu: n.cpu } : {}),
                            pools: n.pools,
                            ...(n.egress ? { egress: n.egress } : {}),
                            tags: n.tags ?? [],
                        };
                    }),
                };
            }
            const modelCatalogs: Partial<Record<ClusterEngine, unknown>> = {};
            for (const eng of allowedEngines) {
                const node = online.find((n) => n.cliAvailability[eng] && n.modelCatalogs[eng] !== undefined);
                if (node) modelCatalogs[eng] = node.modelCatalogs[eng];
            }
            return {
                role: 'member' as const,
                enabled: allowedEngines.length > 0,
                allowedEngines,
                // v2.10.56: members only learn whether a node exists / is online, never the fleet size.
                onlineNodeCount: allowedEngines.length > 0 && online.length > 0 ? 1 : 0,
                totalNodeCount: allowedEngines.length > 0 && nodes.length > 0 ? 1 : 0,
                availableEngines: allowedEngines.length > 0 ? availableEngines.filter((e) => allowedEngines.includes(e)) : [],
                ...(allowedEngines.length > 0 ? { modelCatalogs } : {}),
                pool: {
                    id: memberPoolId ?? DEFAULT_CLUSTER_POOL_ID,
                    name: clusterStore.getPool(memberPoolId ?? DEFAULT_CLUSTER_POOL_ID)?.name ?? clusterStore.getPool(DEFAULT_CLUSTER_POOL_ID)!.name,
                },
            };
        });

        // ---- Compute pools (v2.10.50): read for admin/co_admin, every change for full admins only ----
        /** Pool membership decides what every member may run on: tell all clients to refresh. */
        const notifyPoolChange = async () => {
            const accounts = await db.account.findMany({ where: { enabled: true }, select: { id: true } }).catch(() => [] as Array<{ id: string }>);
            notifyAccountAccessChanged(accounts.map((a) => a.id));
        };
        const auditPool = (actorId: string, action: string, targetId: string, before: unknown, after: unknown) => db.lmcAccessAudit.create({
            data: {
                actorId,
                kind: action.startsWith('machine.') ? 'machine' : 'account',
                targetId,
                action,
                ...(before !== undefined ? { before: before as object } : {}),
                ...(after !== undefined ? { after: after as object } : {}),
            },
        }).catch(() => {});

        scope.get('/v1/lmc/cluster/pools', async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device']);
            if (actor.role !== 'admin' && actor.role !== 'co_admin') throw new AccessError(403, 'admin_required', '仅管理员可执行此操作');
            const nodes = await loadClusterNodes({ poolId: null });
            const pools = await enrichClusterPoolOverviews(buildClusterPoolOverviews(), nodes, clusterBreakers.activeKeys());
            return { pools };
        });

        scope.post('/v1/lmc/cluster/pools', { bodyLimit: 8192 }, async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            requireAdmin(actor.role);
            const body = ClusterPoolCreateSchema.parse(req.body);
            const pool = clusterStore.createPool(body, actor.userId);
            await auditPool(actor.userId, 'cluster.pool.create', actor.userId, undefined, {
                poolId: pool.id,
                name: pool.name,
                departmentIds: pool.departmentIds,
                allowFallbackToDefault: pool.allowFallbackToDefault,
            });
            await notifyPoolChange();
            return { pool: buildClusterPoolOverviews().find((p) => p.id === pool.id) ?? { ...pool, machineIds: [], clusterMachineCount: 0 } };
        });

        scope.put('/v1/lmc/cluster/pools/:poolId', { bodyLimit: 8192 }, async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            requireAdmin(actor.role);
            const { poolId } = poolParams.parse(req.params);
            const body = ClusterPoolUpdateSchema.parse(req.body);
            const before = clusterStore.getPool(poolId);
            const pool = clusterStore.updatePool(poolId, body, actor.userId);
            await auditPool(
                actor.userId,
                'cluster.pool.update',
                actor.userId,
                before ? { poolId, name: before.name, departmentIds: before.departmentIds, allowFallbackToDefault: before.allowFallbackToDefault } : undefined,
                { poolId, name: pool.name, departmentIds: pool.departmentIds, allowFallbackToDefault: pool.allowFallbackToDefault },
            );
            await notifyPoolChange();
            return { pool: buildClusterPoolOverviews().find((p) => p.id === pool.id) ?? { ...pool, machineIds: [], clusterMachineCount: 0 } };
        });

        scope.post('/v1/lmc/cluster/pools/:poolId/rebalance', { bodyLimit: 1024 }, async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            requireAdmin(actor.role);
            const { poolId } = poolParams.parse(req.params);
            if (!clusterStore.poolExists(poolId)) throw new AccessError(404, 'cluster_pool_not_found', '算力池不存在');
            const accounts = await db.account.findMany({ where: { enabled: true }, select: { id: true, role: true }, take: 1000 });
            const departments = await resolveAccountDepartments(accounts.map((a) => a.id)).catch(() => new Map());
            const poolByAccount = await resolveAccountClusterPoolIds(accounts, departments);
            const poolMemberIds = accounts
                .filter((a) => a.role !== 'admin' && poolByAccount.get(a.id) === poolId)
                .map((a) => a.id);
            const poolMachineIds = Object.entries(clusterStore.listMachinePoolIds())
                .filter(([, pid]) => pid === poolId)
                .map(([mid]) => mid);
            const candidateRuns = (poolMemberIds.length > 0 || poolMachineIds.length > 0)
                ? await db.lmcDeviceRun.findMany({
                    where: {
                        OR: [
                            ...(poolMemberIds.length > 0 ? [{ accountId: { in: poolMemberIds } }] : []),
                            ...(poolMachineIds.length > 0 ? [{ machineId: { in: poolMachineIds } }] : []),
                        ],
                        state: 'inactive',
                    },
                    orderBy: { updatedAt: 'desc' },
                    take: 30,
                    select: { sessionId: true },
                })
                : [];
            let rebalanced = 0;
            let skipped = 0;
            let failed = 0;
            for (const run of candidateRuns) {
                try {
                    const res = await rebalanceClusterRun({
                        actorId: actor.userId,
                        sessionId: run.sessionId,
                        dispatch: (id) => dispatchSharedDeviceRun(id),
                        patchMetadata: patchSharedSessionRefreshMetadata,
                    });
                    if (res) rebalanced += 1;
                    else skipped += 1;
                } catch {
                    failed += 1;
                }
            }
            await auditPool(actor.userId, 'cluster.pool.rebalance', actor.userId, undefined, {
                poolId,
                checked: candidateRuns.length,
                rebalanced,
                skipped,
                failed,
            });
            return { poolId, checked: candidateRuns.length, rebalanced, skipped, failed };
        });

        scope.delete('/v1/lmc/cluster/pools/:poolId', async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            requireAdmin(actor.role);
            const { poolId } = poolParams.parse(req.params);
            const before = clusterStore.getPool(poolId);
            const { reassignedMachineIds } = clusterStore.deletePool(poolId, actor.userId);
            await auditPool(
                actor.userId,
                'cluster.pool.delete',
                actor.userId,
                before ? { poolId, name: before.name, departmentIds: before.departmentIds } : undefined,
                { poolId, reassignedMachineIds },
            );
            await notifyPoolChange();
            return { deleted: true as const, reassignedMachineIds };
        });

        scope.put('/v1/lmc/cluster/machines/:machineId/pool', { bodyLimit: 1024 }, async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            requireAdmin(actor.role);
            const { machineId } = machineParams.parse(req.params);
            const { poolId } = MachinePoolBodySchema.parse(req.body);
            const machine = await db.machine.findUnique({ where: { id: machineId }, select: { id: true } });
            if (!machine) throw new AccessError(404, 'machine_not_found', '设备不存在');
            const before = clusterStore.getMachinePoolId(machineId);
            const result = clusterStore.setMachinePool(machineId, poolId, actor.userId);
            await auditPool(actor.userId, 'machine.cluster_pool.update', machineId, { poolId: before }, { poolId: result.poolId });
            await notifyPoolChange();
            return result;
        });

        scope.put('/v1/lmc/machines/:id/cluster-mode', { bodyLimit: 1024 }, async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device']);
            requireAdmin(actor.role);
            const { id: machineId } = idParams.parse(req.params);
            const { mode } = ClusterModeBodySchema.parse(req.body);
            const machine = await db.machine.findUnique({
                where: { id: machineId },
                select: { id: true, accountId: true, account: { select: { role: true, enabled: true } } },
            });
            if (!machine) throw new AccessError(404, 'machine_not_found', '设备不存在');
            if (mode === 'cluster' && (!machine.account?.enabled || machine.account.role !== 'admin')) {
                throw new AccessError(403, 'cluster_admin_owner_required', '仅管理员名下的宿主机可加入动态算力集群');
            }
            const before = clusterStore.getMachineMode(machineId);
            const config = clusterStore.setMachineMode(machineId, mode, actor.userId);
            await db.lmcAccessAudit.create({
                data: {
                    actorId: actor.userId,
                    kind: 'machine',
                    targetId: machineId,
                    action: 'machine.cluster_mode.update',
                    before: { mode: before },
                    after: { mode },
                },
            }).catch(() => {});
            const accounts = await db.account.findMany({ where: { enabled: true }, select: { id: true } }).catch(() => [] as Array<{ id: string }>);
            notifyAccountAccessChanged(accounts.map((a) => a.id));
            let drainSummary: MachineRevocationDrainSummary | undefined;
            if (before === 'cluster' && mode === 'pinned') {
                const liveSessions = await db.session.findMany({
                    where: { active: true, accountId: { not: machine.accountId } },
                    select: { id: true },
                }).catch(() => [] as Array<{ id: string }>);
                const liveSessionIds = liveSessions.map((s) => s.id);
                const runsOnMachine = await db.lmcDeviceRun.findMany({
                    where: {
                        machineId,
                        accountId: { not: machine.accountId },
                        OR: [
                            { state: { in: ['pending', 'claimed'] } },
                            ...(liveSessionIds.length > 0 ? [{ sessionId: { in: liveSessionIds } }] : []),
                        ],
                    },
                    select: { accountId: true, engine: true },
                }).catch(() => [] as Array<{ accountId: string; engine: string }>);
                const enginesByAccount = new Map<string, Set<'claude' | 'codex' | 'agy'>>();
                for (const run of runsOnMachine) {
                    if (run.engine !== 'claude' && run.engine !== 'codex' && run.engine !== 'agy') continue;
                    let set = enginesByAccount.get(run.accountId);
                    if (!set) {
                        set = new Set();
                        enginesByAccount.set(run.accountId, set);
                    }
                    set.add(run.engine);
                }
                if (enginesByAccount.size > 0) {
                    const scopes: MachineRevocationScope[] = Array.from(enginesByAccount.entries()).map(([accountId, set]) => ({
                        accountId,
                        machineId,
                        engines: Array.from(set),
                    }));
                    const summary = await drainRevokedMachineSessions(actor.userId, scopes).catch(() => null);
                    if (hasNonEmptyDrainSummary(summary)) {
                        drainSummary = summary!;
                    }
                }
            }
            return {
                machineId,
                mode: config.mode,
                tags: config.tags ?? [],
                updatedAt: config.updatedAt,
                ...(drainSummary ? { drainSummary } : {}),
            };
        });

        scope.put('/v1/lmc/cluster/machines/:id/tags', { bodyLimit: 2048 }, async req => {
            const actor = await identity(req.headers.authorization, ['web', 'device']);
            requireAdmin(actor.role);
            const { id: machineId } = idParams.parse(req.params);
            const { tags } = ClusterTagsBodySchema.parse(req.body);
            const machine = await db.machine.findUnique({
                where: { id: machineId },
                select: { id: true },
            });
            if (!machine) throw new AccessError(404, 'machine_not_found', '设备不存在');
            const before = clusterStore.getMachineTags(machineId);
            const config = clusterStore.setMachineTags(machineId, tags, actor.userId);
            await db.lmcAccessAudit.create({
                data: {
                    actorId: actor.userId,
                    kind: 'machine',
                    targetId: machineId,
                    action: 'machine.cluster_tags.update',
                    before: { tags: before },
                    after: { tags: config.tags ?? [] },
                },
            }).catch(() => {});
            return {
                machineId,
                mode: config.mode,
                tags: config.tags ?? [],
                updatedAt: config.updatedAt,
            };
        });

        scope.patch('/v1/lmc/cluster/settings', { bodyLimit: 2048 }, async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            requireAdmin(actor.role);
            const patch = ClusterSettingsPatchSchema.parse(req.body ?? {});
            const settings = clusterStore.updateSettings(patch);
            await db.lmcAccessAudit.create({
                data: { actorId: actor.userId, kind: 'account', targetId: actor.userId, action: 'cluster.settings.update', after: settings },
            }).catch(() => {});
            return { settings };
        });

        scope.post('/v1/lmc/cluster/breakers/reset', { bodyLimit: 1024 }, async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            requireAdmin(actor.role);
            const { key } = BreakerResetBodySchema.parse(req.body ?? {});
            const cleared = clusterBreakers.reset(key);
            return { cleared, breakers: clusterBreakers.list() };
        });

        scope.post('/v1/lmc/cluster/health-signal', { bodyLimit: 1024 }, async req => {
            const actor = await identity(req.headers.authorization, ['device', 'session']);
            const body = HealthSignalBodySchema.parse(req.body);
            if (actor.kind === 'device') {
                const machine = await db.machine.findUnique({ where: { id: body.machineId }, select: { accountId: true } });
                if (!machine || machine.accountId !== actor.userId) {
                    throw new AccessError(403, 'machine_forbidden', '仅可上报本人宿主机的健康信号');
                }
            } else {
                const rtScope = parseRuntimeScope(actor.extras);
                if (!rtScope || rtScope.machineId !== body.machineId) {
                    throw new AccessError(403, 'machine_scope_mismatch', '会话凭据仅可上报所属宿主机的健康信号');
                }
                const target = breakerKeyForSignal({ kind: body.kind as (typeof CLUSTER_HEALTH_SIGNAL_KINDS)[number], machineId: body.machineId, ...(body.engine ? { engine: body.engine } : {}), ...(body.poolId ? { poolId: body.poolId } : {}), ...(body.scope ? { scope: body.scope } : {}) });
                if (target?.scope === 'machine' || (body.kind === 'recovered' && actor.role !== 'admin')) {
                    throw new AccessError(403, 'device_token_required', '仅宿主机守护进程可操作主机级熔断或重置熔断状态');
                }
                if ((body.kind === 'egress_unreachable' || body.kind === 'region_restricted') && !body.engine) {
                    throw new AccessError(403, 'device_token_required', '会话凭据上报网络出口异常必须指定所属引擎');
                }
                if (body.poolId && body.engine) {
                    const nodes = await loadClusterNodes();
                    const hostNode = nodes.find((n) => n.machineId === body.machineId);
                    const hostPoolId = hostNode?.pools[body.engine]?.poolId;
                    if (!hostPoolId || hostPoolId !== body.poolId) {
                        throw new AccessError(403, 'pool_scope_mismatch', '会话凭据上报的订阅池与所属宿主机不一致');
                    }
                }
            }
            const entry = clusterBreakers.record({
                kind: body.kind as (typeof CLUSTER_HEALTH_SIGNAL_KINDS)[number],
                machineId: body.machineId,
                ...(body.engine ? { engine: body.engine } : {}),
                ...(body.poolId ? { poolId: body.poolId } : {}),
                ...(body.scope ? { scope: body.scope } : {}),
            }, actor.kind === 'session' ? { kind: 'session', accountId: actor.userId, admin: actor.role === 'admin' } : { kind: 'device' });
            return { ok: true, breaker: entry };
        });

        scope.post('/v1/lmc/cluster/runs', { bodyLimit: 4096 }, async req => {
            const actor = await identity(req.headers.authorization, ['web', 'session']);
            const body = ClusterRunBodySchema.parse(req.body);
            if (actor.kind === 'session') {
                const rtScope = parseRuntimeScope(actor.extras);
                if (!rtScope || !body.hubSessionId || rtScope.sessionId !== body.hubSessionId) {
                    throw new AccessError(403, 'hub_scope_mismatch', '会话凭据仅可为本会话创建集群执行单元');
                }
            } else if (actor.role !== 'admin' && actor.kind === 'web' && body.hubSessionId) {
                throw new AccessError(403, 'hub_scope_mismatch', '仅中枢会话凭据可创建集群执行单元');
            }
            const sessionRole: PolicySessionRole = (actor.kind === 'session' && Boolean(body.hubSessionId))
                ? 'worker'
                : 'interactive';
            return createClusterRun({
                actor: { userId: actor.userId, role: actor.role as AccountRole },
                sessionRole,
                request: body,
            });
        });

        scope.post('/v1/lmc/runtime/:id/rebalance', { bodyLimit: 1024 }, async req => {
            const actor = await identity(req.headers.authorization, ['web']);
            const { id: sessionId } = idParams.parse(req.params);
            const { targetMachineId } = RebalanceBodySchema.parse(req.body ?? {});
            const result = await migrateSharedDeviceSession({
                actorId: actor.userId,
                actorRole: actor.role,
                sessionId,
                ...(targetMachineId ? { targetMachineId } : {}),
                dispatch: (id, opts) => dispatchSharedDeviceRun(id, opts),
            });
            return { type: 'success' as const, ...result };
        });

        /** Authorizes sync access: session runner of that session, or the run's host-owner device. */
        const authorizeSync = async (actor: { userId: string; kind: TokenKind; extras?: unknown }, sessionId: string) => {
            const [session, run] = await Promise.all([
                db.session.findUnique({ where: { id: sessionId }, select: { accountId: true } }),
                db.lmcDeviceRun.findUnique({ where: { sessionId } }),
            ]);
            if (!session) throw new AccessError(404, 'not_found', '会话不存在');
            if (actor.kind === 'session') {
                const rtScope = parseRuntimeScope(actor.extras);
                if (!rtScope || rtScope.sessionId !== sessionId) {
                    throw new AccessError(403, 'session_scope_mismatch', '会话凭据仅可访问本会话的同步仓');
                }
                if (run && run.machineId !== rtScope.machineId) {
                    throw new AccessError(409, 'stale_lease', '会话已迁移到其他节点');
                }
                return { accountId: session.accountId, machineId: rtScope.machineId };
            }
            if (run ? run.hostOwnerId !== actor.userId : session.accountId !== actor.userId) {
                throw new AccessError(403, 'session_forbidden', '无权访问该会话同步仓');
            }
            return { accountId: session.accountId, machineId: run?.machineId ?? 'owner' };
        };

        const clusterPushAdmission = createInFlightAdmission(8);
        const clusterPushAdmissions = new WeakMap<
            object,
            { actor: Awaited<ReturnType<typeof identity>>; release: () => void }
        >();

        scope.post('/v1/lmc/cluster/sync/:sessionId/push', {
            bodyLimit: 48 * 1024 * 1024,
            onRequest: async (req, reply) => {
                // Authenticate and cap concurrency BEFORE Fastify buffers or parses up to 48 MiB.
                const actor = await identity(req.headers.authorization, ['session', 'device']);
                const slot = clusterPushAdmission.acquire(req, reply);
                if (!slot.ok) {
                    throw slot.reason === 'closed'
                        ? new AccessError(400, 'client_closed', '连接已断开')
                        : new AccessError(503, 'cluster_sync_busy', '集群同步写入繁忙，请稍后重试');
                }
                clusterPushAdmissions.set(req, { actor, release: slot.release });
            },
        }, async req => {
            const admitted = clusterPushAdmissions.get(req);
            try {
                const actor = admitted?.actor ?? await identity(req.headers.authorization, ['session', 'device']);
                const { sessionId } = sessionParams.parse(req.params);
                const body = ClusterSyncPushBodySchema.parse(req.body);
                const access = await authorizeSync(actor, sessionId);
                return pushClusterSyncChunk({ sessionId, accountId: access.accountId, machineId: access.machineId, body });
            } finally {
                admitted?.release();
            }
        });

        scope.get('/v1/lmc/cluster/sync/:sessionId/pull', async req => {
            const actor = await identity(req.headers.authorization, ['device', 'session']);
            const { sessionId } = sessionParams.parse(req.params);
            const { sinceSeq } = PullQuerySchema.parse(req.query ?? {});
            const access = await authorizeSync(actor, sessionId);
            const result = pullClusterSyncChunks(sessionId, sinceSeq ?? 0);
            if (!result) return { hasVault: false };
            if (result.meta.accountId !== access.accountId) throw new AccessError(403, 'session_forbidden', '无权访问该会话同步仓');
            return { hasVault: true, ...result };
        });
    });
}
