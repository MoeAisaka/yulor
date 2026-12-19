import { createHash } from 'node:crypto';
import { db } from '@/storage/db';
import { AccessError, type AccountRole } from './policy';
import { clusterStore, DEFAULT_CLUSTER_POOL_ID } from './clusterStore';
import { clusterBreakers, selectClusterHost, type ClusterEngine } from './clusterScheduler';
import { readVaultMeta } from './clusterSessionSync';
import { buildClusterCandidates, loadClusterNodes, resolveAccountPreferredClusterTags, resolveClusterAllowedEngines } from './clusterRuntime';
import { poolAllowsFallbackToDefault, resolveAccountClusterPoolId } from './clusterPools';
import { createAndDispatchSharedWorkerRun, type SharedRunBotContext } from './deviceRuns';
import { assertModelSelectionAllowed, resolveEffectiveMemberPolicy, type PolicySessionRole } from './memberPolicies';

/**
 * One place that turns "run this engine for this account on the compute cluster" into a session:
 * cluster permission, model policy, idempotent retries, host selection and breaker bookkeeping.
 * `POST /v1/lmc/cluster/runs` and the server-side chat robot both call it, so the two can never
 * disagree on scheduling or on what trips a breaker.
 */

export interface ClusterRunRequest {
    requestId: string;
    engine: ClusterEngine;
    title?: string;
    project?: string;
    modelMode?: string;
    effortLevel?: string;
    permissionMode?: string;
    fastMode?: boolean;
    hubSessionId?: string;
    /** Honoured for admins only. */
    preferredMachineId?: string;
    /** Honoured for admins only. */
    requiredTags?: string[];
    preferredTags?: string[];
}

export interface ClusterRunResult {
    sessionId: string;
    state: string;
    machineId: string;
    machineName: string;
    leaseEpoch: number;
    resolvedPoolId?: string;
    actualPoolId?: string;
    fallbackUsed?: boolean;
}

/** Same request id on retry, a different but stable one per fallback host. */
export function deterministicFallbackRequestId(baseRequestId: string, attemptIdx: number): string {
    if (attemptIdx <= 0) return baseRequestId;
    const h = createHash('sha256').update(`${baseRequestId}:cluster-fallback:${attemptIdx}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/**
 * Creates (or, for a repeated `requestId`, returns) a cluster-managed session for `actor`.
 * The caller has already established who the actor is and which session role applies;
 * `botContext` is set only by the server-side chat robot.
 */
export async function createClusterRun(input: {
    actor: { userId: string; role: AccountRole };
    sessionRole: PolicySessionRole;
    request: ClusterRunRequest;
    botContext?: SharedRunBotContext;
    /**
     * Server-internal only (never taken from a request): schedule inside this pool instead of the
     * actor's own. The chat robot uses it for shared group sessions; null means every pool.
     */
    poolId?: string | null;
}): Promise<ClusterRunResult> {
    const { actor, sessionRole, request: body } = input;
    const allowed = await resolveClusterAllowedEngines(actor.userId);
    if (allowed.length === 0) throw new AccessError(403, 'cluster_forbidden', '当前账号未开通动态算力集群');
    if (!allowed.includes(body.engine)) throw new AccessError(403, 'engine_forbidden', '你没有在动态算力集群上使用该 CLI 引擎的权限');
    assertModelSelectionAllowed({
        role: actor.role,
        policy: resolveEffectiveMemberPolicy(actor.userId, actor.role),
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

    // v2.10.50: members are scheduled strictly inside their own compute pool; admins across all pools.
    // v2.10.72: if a custom pool enables `allowFallbackToDefault`, overflow to `default` ONLY when
    // every primary pool node is unavailable/exhausted/tripped.
    const poolId = input.poolId !== undefined ? input.poolId : await resolveAccountClusterPoolId(actor.userId, actor.role);
    const primaryNodes = (await loadClusterNodes({ poolId })).filter((n) => n.ownerId !== actor.userId || actor.role === 'admin');
    const primaryCandidates = await buildClusterCandidates(primaryNodes, body.engine, actor.userId);
    const mcpPreferredTags = resolveAccountPreferredClusterTags(actor.userId, actor.role);
    const mergedPreferredTags = Array.from(new Set([...(body.preferredTags ?? []), ...mcpPreferredTags]));
    const selectFrom = (candidates: Awaited<ReturnType<typeof buildClusterCandidates>>) => selectClusterHost({
        engine: body.engine,
        candidates,
        activeBreakers: clusterBreakers.activeKeys(),
        settings: clusterStore.getSettings(),
        modelMode: body.modelMode ?? null,
        preferredMachineId: actor.role === 'admin' ? (body.preferredMachineId ?? null) : null,
        requiredTags: actor.role === 'admin' ? (body.requiredTags ?? null) : null,
        preferredTags: mergedPreferredTags.length > 0 ? mergedPreferredTags : null,
    });
    const primarySelection = selectFrom(primaryCandidates);
    let nodes = primaryNodes;
    let selection = primarySelection;
    let fallbackUsed = false;

    const canFallback = poolAllowsFallbackToDefault(poolId);
    if (selection.ranked.length === 0 && canFallback) {
        const defaultNodes = (await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID }))
            .filter((n) => n.ownerId !== actor.userId || actor.role === 'admin');
        if (defaultNodes.length > 0) {
            const defaultCandidates = await buildClusterCandidates(defaultNodes, body.engine, actor.userId);
            const fallbackSelection = selectFrom(defaultCandidates);
            if (fallbackSelection.ranked.length > 0) {
                nodes = defaultNodes;
                selection = fallbackSelection;
                fallbackUsed = true;
            }
        }
    }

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

    const attemptList: Array<{ machineId: string; nodeList: typeof primaryNodes; isFallback: boolean }> = selection.ranked
        .slice(0, 3)
        .map((c) => ({ machineId: c.machineId, nodeList: nodes, isFallback: fallbackUsed }));

    if (!fallbackUsed && canFallback) {
        const defaultNodes = (await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID }))
            .filter((n) => n.ownerId !== actor.userId || actor.role === 'admin');
        if (defaultNodes.length > 0) {
            const defaultCandidates = await buildClusterCandidates(defaultNodes, body.engine, actor.userId);
            const fallbackSelection = selectFrom(defaultCandidates);
            for (const c of fallbackSelection.ranked.slice(0, 2)) {
                if (!attemptList.some((a) => a.machineId === c.machineId)) {
                    attemptList.push({ machineId: c.machineId, nodeList: defaultNodes, isFallback: true });
                }
            }
        }
    }

    let lastError: unknown = null;
    const attempts = attemptList.slice(0, 3);
    for (let idx = 0; idx < attempts.length; idx += 1) {
        const choice = attempts[idx];
        try {
            const { sessionId } = await createAndDispatchSharedWorkerRun({
                actorId: actor.userId,
                machineId: choice.machineId,
                engine: body.engine,
                requestId: deterministicFallbackRequestId(body.requestId, idx),
                cluster: { leaseEpoch: 1, ...(choice.isFallback ? { overflowFallback: true } : {}) },
                ...(body.title ? { title: body.title } : {}),
                ...(body.project ? { project: body.project } : {}),
                ...(body.modelMode ? { modelMode: body.modelMode } : {}),
                ...(body.effortLevel ? { effortLevel: body.effortLevel } : {}),
                ...(body.permissionMode ? { permissionMode: body.permissionMode } : {}),
                ...(body.fastMode !== undefined ? { fastMode: body.fastMode } : {}),
                ...(body.hubSessionId ? { hubSessionId: body.hubSessionId } : {}),
                sessionRole,
                ...(input.botContext ? { botContext: input.botContext } : {}),
            });
            const node = choice.nodeList.find((n) => n.machineId === choice.machineId);
            const resolvedPoolId = poolId ?? clusterStore.getMachinePoolId(choice.machineId);
            const actualPoolId = choice.isFallback ? DEFAULT_CLUSTER_POOL_ID : clusterStore.getMachinePoolId(choice.machineId);
            return {
                sessionId,
                state: 'active',
                machineId: choice.machineId,
                machineName: node?.name ?? choice.machineId,
                leaseEpoch: 1,
                resolvedPoolId,
                actualPoolId,
                ...(choice.isFallback ? { fallbackUsed: true } : {}),
            };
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
}
