import { createHash } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '@/storage/db';
import { lmcAuth } from '../auth';
import { AccessError, SHARED_MACHINE_ENGINES, type AccountRole } from './policy';
import { clusterStore, ClusterMachineTagsSchema, ClusterSettingsPatchSchema, MACHINE_CLUSTER_MODES } from './clusterStore';
import {
    clusterBreakers,
    breakerKeyForSignal,
    CLUSTER_HEALTH_SIGNAL_KINDS,
    engineBreakerKey,
    machineBreakerKey,
    selectClusterHost,
    type ClusterEngine,
} from './clusterScheduler';
import {
    cleanupStaleClusterVaults,
    ClusterSyncPushBodySchema,
    pullClusterSyncChunks,
    pushClusterSyncChunk,
    readVaultMeta,
    SAFE_SESSION_ID,
} from './clusterSessionSync';
import { buildClusterCandidates, loadClusterNodes, resolveAccountPreferredClusterTags, resolveClusterAllowedEngines } from './clusterRuntime';
import {
    createAndDispatchSharedWorkerRun,
    dispatchSharedDeviceRun,
} from './deviceRuns';
import { assertModelSelectionAllowed, memberPolicyStore, resolveEffectiveMemberPolicy, type PolicySessionRole } from './memberPolicies';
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
const PullQuerySchema = z.object({ sinceSeq: z.coerce.number().int().nonnegative().max(1_000_000).optional() }).strict();

function deterministicFallbackRequestId(baseRequestId: string, attemptIdx: number): string {
    if (attemptIdx <= 0) return baseRequestId;
    const h = createHash('sha256').update(`${baseRequestId}:cluster-fallback:${attemptIdx}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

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

        /** Resolves token identity + live account; refuses disabled and pending-approval accounts. */
        const identity = async (header: string | undefined, kinds: readonly TokenKind[]) => {
            const verified = await lmcAuth.verifyToken(header?.replace(/^Bearer\s+/i, '').trim() ?? '');
            if (!verified || !kinds.includes(verified.kind as TokenKind)) {
                throw new AccessError(401, 'identity_required', '登录身份不匹配');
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
            const nodes = await loadClusterNodes();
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
                return {
                    role: 'admin' as const,
                    settings: clusterStore.getSettings(),
                    breakers: clusterBreakers.list(),
                    allowedEngines,
                    onlineNodeCount: online.length,
                    totalNodeCount: nodes.length,
                    availableEngines,
                    nodes: nodes.map((n) => ({
                        machineId: n.machineId,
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
                    })),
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
                onlineNodeCount: allowedEngines.length > 0 ? online.length : 0,
                totalNodeCount: allowedEngines.length > 0 ? nodes.length : 0,
                availableEngines: allowedEngines.length > 0 ? availableEngines.filter((e) => allowedEngines.includes(e)) : [],
                ...(allowedEngines.length > 0 ? { modelCatalogs } : {}),
            };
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
            const allowed = await resolveClusterAllowedEngines(actor.userId);
            if (allowed.length === 0) throw new AccessError(403, 'cluster_forbidden', '当前账号未开通动态算力集群');
            if (!allowed.includes(body.engine)) throw new AccessError(403, 'engine_forbidden', '你没有在动态算力集群上使用该 CLI 引擎的权限');
            const sessionRole: PolicySessionRole = (actor.kind === 'session' && Boolean(body.hubSessionId))
                ? 'worker'
                : 'interactive';
            assertModelSelectionAllowed({
                role: actor.role as AccountRole,
                policy: resolveEffectiveMemberPolicy(actor.userId, actor.role as AccountRole),
                engine: body.engine,
                modelMode: body.modelMode ?? null,
                effortLevel: body.effortLevel ?? null,
                fastMode: body.fastMode ?? null,
                sessionRole,
            });

            // Idempotency check BEFORE host selection so retries never trip breakers or duplicate sessions.
            const candidateReqIds = [0, 1, 2].map((i) => deterministicFallbackRequestId(body.requestId, i));
            const existingRun = typeof db.lmcDeviceRun?.findFirst === 'function'
                ? await db.lmcDeviceRun.findFirst({
                    where: { accountId: actor.userId, requestId: { in: candidateReqIds } },
                })
                : null;
            if (existingRun) {
                if (existingRun.engine !== body.engine) {
                    throw new AccessError(409, 'request_conflict', '创建请求已用于另一引擎');
                }
                const nodesForName = await loadClusterNodes();
                const matchedNode = nodesForName.find((n) => n.machineId === existingRun.machineId);
                let existingEpoch = 1;
                try {
                    existingEpoch = Math.max(1, readVaultMeta(existingRun.sessionId)?.leaseEpoch ?? 1);
                } catch {
                    existingEpoch = 1;
                }
                return {
                    sessionId: existingRun.sessionId,
                    state: existingRun.state,
                    machineId: existingRun.machineId,
                    machineName: matchedNode?.name ?? existingRun.machineId,
                    leaseEpoch: existingEpoch,
                };
            }

            const nodes = (await loadClusterNodes()).filter((n) => n.ownerId !== actor.userId || actor.role === 'admin');
            const candidates = await buildClusterCandidates(nodes, body.engine, actor.userId);
            const mcpPreferredTags = resolveAccountPreferredClusterTags(actor.userId, actor.role);
            const mergedPreferredTags = Array.from(new Set([...(body.preferredTags ?? []), ...mcpPreferredTags]));
            const selection = selectClusterHost({
                engine: body.engine,
                candidates,
                activeBreakers: clusterBreakers.activeKeys(),
                settings: clusterStore.getSettings(),
                modelMode: body.modelMode ?? null,
                preferredMachineId: actor.role === 'admin' ? (body.preferredMachineId ?? null) : null,
                requiredTags: actor.role === 'admin' ? (body.requiredTags ?? null) : null,
                preferredTags: mergedPreferredTags.length > 0 ? mergedPreferredTags : null,
            });
            if (selection.ranked.length === 0) {
                const reasons = Object.values(selection.excluded);
                const egressBlocked = reasons.length > 0 && reasons.every((r) => (
                    r === 'egress_unreachable' || r === 'egress_region_restricted' || r === 'engine_breaker' || r === 'offline' || r === 'cli_missing'
                )) && reasons.some((r) => r === 'egress_unreachable' || r === 'egress_region_restricted');
                throw new AccessError(
                    503,
                    egressBlocked ? 'cluster_egress_unavailable' : 'no_cluster_node',
                    egressBlocked
                        ? '当前集群节点的该引擎网络出口均不可达或地区受限，请检查出口状态后重试'
                        : '暂无可用的健康集群节点，请稍后重试',
                    actor.role === 'admin' || actor.role === 'co_admin' ? { excluded: selection.excluded } : undefined,
                );
            }
            let lastError: unknown = null;
            const attempts = selection.ranked.slice(0, 3);
            for (let idx = 0; idx < attempts.length; idx += 1) {
                const choice = attempts[idx];
                try {
                    const { sessionId } = await createAndDispatchSharedWorkerRun({
                        actorId: actor.userId,
                        machineId: choice.machineId,
                        engine: body.engine,
                        requestId: deterministicFallbackRequestId(body.requestId, idx),
                        cluster: { leaseEpoch: 1 },
                        ...(body.title ? { title: body.title } : {}),
                        ...(body.project ? { project: body.project } : {}),
                        ...(body.modelMode ? { modelMode: body.modelMode } : {}),
                        ...(body.effortLevel ? { effortLevel: body.effortLevel } : {}),
                        ...(body.permissionMode ? { permissionMode: body.permissionMode } : {}),
                        ...(body.fastMode !== undefined ? { fastMode: body.fastMode } : {}),
                        ...(body.hubSessionId ? { hubSessionId: body.hubSessionId } : {}),
                        sessionRole,
                    });
                    const node = nodes.find((n) => n.machineId === choice.machineId);
                    return { sessionId, state: 'active', machineId: choice.machineId, machineName: node?.name ?? choice.machineId, leaseEpoch: 1 };
                } catch (error) {
                    lastError = error;
                    // Policy and idempotency refusals are not node faults: stop immediately without tripping any breaker.
                    if (error instanceof AccessError && ([400, 403, 404].includes(error.status) || error.code === 'request_conflict')) {
                        throw error;
                    }
                    if (error instanceof AccessError && error.code === 'concurrency_limit') {
                        const scopeKind = (error.details as { concurrency?: { scope?: unknown } } | undefined)?.concurrency?.scope;
                        if (scopeKind === 'machine') {
                            clusterBreakers.record({ kind: 'concurrency_limit', machineId: choice.machineId });
                        }
                    } else {
                        clusterBreakers.record({ kind: 'start_failed', machineId: choice.machineId });
                    }
                }
            }
            throw lastError ?? new AccessError(503, 'no_cluster_node', '暂无可用的健康集群节点，请稍后重试');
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

        scope.post('/v1/lmc/cluster/sync/:sessionId/push', { bodyLimit: 12 * 1024 * 1024 }, async req => {
            const actor = await identity(req.headers.authorization, ['session', 'device']);
            const { sessionId } = sessionParams.parse(req.params);
            const body = ClusterSyncPushBodySchema.parse(req.body);
            const access = await authorizeSync(actor, sessionId);
            return pushClusterSyncChunk({ sessionId, accountId: access.accountId, machineId: access.machineId, body });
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
