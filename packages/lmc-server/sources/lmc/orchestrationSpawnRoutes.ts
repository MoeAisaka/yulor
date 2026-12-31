import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { log } from '@/utils/log';
import { AccessError, type AccountRole, type SharedMachineEngine } from './access/policy';
import { assertModelSelectionAllowed, resolveEffectiveMemberPolicy, type PolicySessionRole } from './access/memberPolicies';
import { parseRuntimeScope, type RuntimeScope } from './access/runtimeScope';
import { extractConcurrencyLimitError } from './access/deviceRuns';

/** Overall server deadline kept strictly below the CLI's 115s HTTP timeout. */
const ORCHESTRATION_TOTAL_TIMEOUT_MS = 95_000;
const RESUME_STEP_CAP_MS = 45_000;
const MIN_SPAWN_REMAINING_MS = 5_000;
const OWNER_DEDUPE_TTL_MS = 5 * 60_000;
const OWNER_DEDUPE_MAX_ENTRIES = 500;

const SAFE_WORKTREE_BRANCH_RE = /^[A-Za-z0-9][A-Za-z0-9._/-]{0,119}$/;

export function isValidWorktreeBranch(value: string): boolean {
    if (!SAFE_WORKTREE_BRANCH_RE.test(value)) return false;
    if (value.includes('..') || value.includes('//') || value.endsWith('/') || value.endsWith('.lock') || value.includes('@{')) {
        return false;
    }
    return true;
}

const spawnWorkerBodySchema = z.object({
    hubSessionId: z.string().regex(/^[\w-]{1,191}$/),
    machine: z.string().trim().min(1).max(191),
    directory: z.string().trim().min(1).max(1024),
    agent: z.enum(['claude', 'codex', 'agy']),
    model: z.string().trim().min(1).max(128).refine((v) => !/\s|·/.test(v) && v !== 'default', 'Invalid model'),
    effort: z.string().trim().min(1).max(64).refine((v) => !/\s|·/.test(v), 'Invalid effort'),
    permissionMode: z.string().trim().min(1).max(64).optional(),
    title: z.string().trim().min(1).max(160),
    resumeSessionId: z.string().regex(/^[\w-]{1,191}$/).optional(),
    resumeOnly: z.boolean().optional(),
    isolation: z.enum(['shared', 'worktree']).optional(),
    worktreeBranch: z.string().trim().min(1).max(120).refine(isValidWorktreeBranch, 'Invalid worktree branch').optional(),
    worktreeName: z.string().trim().min(1).max(120).optional(),
    requestId: z.string().trim().min(1).max(128).optional(),
}).strict();

export type OrchestrationSpawnBody = z.infer<typeof spawnWorkerBodySchema>;

export interface ResolvedTargetMachine {
    kind: 'owner' | 'shared';
    machineId: string;
    machineName: string;
    ownerId: string;
    hasEncryptionKey: boolean;
}

export interface HubSessionRecord {
    id: string;
    role: 'hub' | 'worker' | 'none';
    sharedProject?: string;
}

export interface ResumeSessionCheck {
    exists: boolean;
    machineId?: string;
    isSharedDevice?: boolean;
    workerHubSessionId?: string;
}

export interface OrchestrationSpawnRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    loadAccount: (userId: string) => Promise<{ id: string; enabled: boolean; role?: AccountRole } | null>;
    spawnSpecialistChild?: (scope: RuntimeScope, accountId: string, input: OrchestrationSpawnBody) => Promise<OwnerSpawnSuccessResponse>;
    loadHubSession: (actorId: string, hubSessionId: string) => Promise<HubSessionRecord | null>;
    resolveTargetMachine: (
        actorId: string,
        actorKind: string,
        wantedMachine: string,
        agent: SharedMachineEngine,
    ) => Promise<ResolvedTargetMachine | null>;
    checkResumeSession: (actorId: string, resumeSessionId: string) => Promise<ResumeSessionCheck>;
    callOwnerMachineRpc: (
        ownerId: string,
        machineId: string,
        method: 'spawn-happy-session' | 'resume-happy-session',
        payload: Record<string, unknown>,
        timeoutMs: number,
    ) => Promise<Record<string, unknown> | null>;
    createSharedWorker: (input: {
        actorId: string;
        machineId: string;
        engine: SharedMachineEngine;
        title: string;
        project?: string;
        modelMode: string;
        effortLevel: string;
        permissionMode?: string;
        hubSessionId: string;
        requestId: string;
        sessionRole?: PolicySessionRole;
    }) => Promise<{ sessionId: string }>;
    resumeSharedWorker: (input: {
        actorId: string;
        hubSessionId: string;
        sessionId: string;
        machineId: string;
        modelMode: string;
        effortLevel: string;
        permissionMode?: string;
        sessionRole?: PolicySessionRole;
    }) => Promise<{ sessionId: string }>;
    /** Optional clock override for deterministic deadline tests. */
    now?: () => number;
}

/**
 * Resolve one target machine from name/host matches.
 * Rejects ambiguity (even when all matching machines are offline) instead of
 * picking an arbitrary machine.
 */
export async function pickTargetMachineFromMatches(
    wanted: string,
    matches: ResolvedTargetMachine[],
    isOnline: (machine: ResolvedTargetMachine) => Promise<boolean>,
): Promise<ResolvedTargetMachine | null> {
    if (matches.length === 0) return null;
    if (matches.length === 1) return matches[0];
    const onlineFlags = await Promise.all(matches.map((m) => isOnline(m)));
    const online = matches.filter((_, i) => onlineFlags[i]);
    if (online.length === 1) return online[0];
    const list = (online.length > 1 ? online : matches).map((m) => m.machineId).join(', ');
    throw new AccessError(
        409,
        'ambiguous_machine',
        `存在多台同名设备「${wanted}」(${list})，请改用明确 machineId`,
    );
}

function bearerToken(req: FastifyRequest): string {
    const auth = req.headers.authorization;
    return typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

function extractRawRpcError(response: Record<string, unknown> | null): string {
    if (!response) return '';
    const raw = response.errorMessage ?? response.error;
    return typeof raw === 'string' ? raw.trim() : '';
}

function sanitizeClientError(raw: string, fallback: string): string {
    if (!raw) return fallback;
    const singleLine = raw.split(/\r?\n/)[0]?.trim() ?? '';
    if (!singleLine) return fallback;
    // Avoid leaking stack frames or internal filesystem traces; keep concise actionable reasons.
    if (/^\s*at\s+/.test(singleLine) || singleLine.includes('PrismaClient') || singleLine.includes('SQL')) {
        return fallback;
    }
    return singleLine.slice(0, 240);
}

function sendAccessError(reply: { code: (s: number) => { send: (body: unknown) => unknown } }, error: AccessError) {
    return reply.code(error.status).send({
        error: error.message,
        code: error.code,
        ...(error.details ?? {}),
    });
}

type OwnerSpawnSuccessResponse = {
    type: 'success';
    sessionId: string;
    machineId: string;
    machineName: string;
    resumed: boolean;
    directory?: string;
    worktreeBranch?: string;
    worktreeHeadSha?: string;
    worktreeSetupSummary?: string;
};

type OwnerDedupeOutcome =
    | { status: 200; body: OwnerSpawnSuccessResponse }
    | { status: number; body: Record<string, unknown> };

type OwnerDedupeEntry = {
    expiresAt: number;
    promise: Promise<OwnerDedupeOutcome>;
};

export function registerOrchestrationSpawnRoutes(
    app: FastifyInstance,
    deps: OrchestrationSpawnRouteDeps,
): void {
    const nowFn = deps.now ?? (() => Date.now());
    const ownerDedupe = new Map<string, OwnerDedupeEntry>();

    const pruneDedupe = (now: number) => {
        if (ownerDedupe.size <= OWNER_DEDUPE_MAX_ENTRIES / 2) return;
        for (const [k, v] of ownerDedupe) {
            if (v.expiresAt <= now) ownerDedupe.delete(k);
        }
        while (ownerDedupe.size >= OWNER_DEDUPE_MAX_ENTRIES) {
            const oldest = ownerDedupe.keys().next().value;
            if (!oldest) break;
            ownerDedupe.delete(oldest);
        }
    };

    app.post('/v1/lmc/orchestration/spawn-worker', { bodyLimit: 16_384 }, async (req, reply) => {
        reply.header('Cache-Control', 'no-store');
        if (req.headers.origin && req.headers.origin !== deps.origin) {
            return reply.code(403).send({ error: '请求来源无效', code: 'invalid_origin' });
        }

        const token = bearerToken(req);
        if (!token) {
            return reply.code(401).send({ error: '缺少认证凭据', code: 'unauthorized' });
        }
        const verified = await deps.verifyToken(token);
        if (!verified || !['device', 'session', 'web'].includes(verified.kind)) {
            return reply.code(401).send({ error: '认证凭据无效或已过期', code: 'unauthorized' });
        }

        const account = await deps.loadAccount(verified.userId);
        if (!account?.enabled) {
            return reply.code(403).send({ error: '当前账号已停用或不存在', code: 'account_unavailable' });
        }

        const parsed = spawnWorkerBodySchema.safeParse(req.body);
        if (!parsed.success) {
            return reply.code(400).send({
                error: parsed.error.issues[0]?.message || '请求参数无效',
                code: 'invalid_request',
            });
        }
        const input = parsed.data;

        if (verified.kind === 'web' && account.role && account.role !== 'admin') {
            return reply.code(403).send({
                error: '仅中枢会话凭据可发起执行单元调度',
                code: 'hub_scope_mismatch',
            });
        }
        if (verified.kind === 'session') {
            const rtScope = parseRuntimeScope(verified.extras);
            if (rtScope?.specialistChildWorker) {
                return reply.code(403).send({ code: 'worker_recursion_forbidden', error: 'Workers cannot spawn workers' });
            }
            if (!rtScope || rtScope.sessionId !== input.hubSessionId) {
                return reply.code(403).send({
                    error: '会话凭据仅可为自身中枢会话发起跨机执行单元',
                    code: 'hub_scope_mismatch',
                });
            }
        }

        const startedAt = nowFn();
        const deadline = startedAt + ORCHESTRATION_TOTAL_TIMEOUT_MS;

        try {
            const scope = verified.kind === 'session' ? parseRuntimeScope(verified.extras) : null;
            if (scope?.specialistService) {
                if (!scope.allowChildWorkers || !scope.specialistRunId || !scope.specialistId || scope.botMode
                    || scope.quickAsk || scope.confidential || input.resumeSessionId || input.resumeOnly || !deps.spawnSpecialistChild) {
                    throw new AccessError(403, 'specialist_worker_forbidden', '专员未获授权或不可唤醒已有会话');
                }
                return reply.send(await deps.spawnSpecialistChild(scope, verified.userId, input));
            }
            const hub = await deps.loadHubSession(verified.userId, input.hubSessionId);
            if (!hub) {
                return reply.code(404).send({ error: '指定的中枢会话不存在或不属于当前账号', code: 'hub_not_found' });
            }
            if (hub.role === 'worker') {
                return reply.code(403).send({
                    error: '执行单元不能再创建子执行单元，请向所属中枢汇报',
                    code: 'worker_cannot_spawn',
                });
            }

            const target = await deps.resolveTargetMachine(
                verified.userId,
                verified.kind,
                input.machine,
                input.agent,
            );
            if (!target) {
                return reply.code(404).send({
                    error: `找不到可用的目标设备「${input.machine}」`,
                    code: 'machine_not_found',
                });
            }

            let canResume = false;
            if (input.resumeSessionId) {
                const resumeCheck = await deps.checkResumeSession(verified.userId, input.resumeSessionId);
                if (!resumeCheck.exists) {
                    if (input.resumeOnly) {
                        return reply.code(404).send({
                            error: `要唤醒的会话 ${input.resumeSessionId} 不存在或不属于当前账号`,
                            code: 'resume_session_not_found',
                        });
                    }
                } else if (resumeCheck.workerHubSessionId !== input.hubSessionId) {
                    return reply.code(403).send({
                        error: '目标会话不是当前中枢绑定的执行单元，禁止跨中枢唤醒',
                        code: 'resume_hub_mismatch',
                    });
                } else if (resumeCheck.machineId && resumeCheck.machineId !== target.machineId) {
                    if (input.resumeOnly) {
                        return reply.code(409).send({
                            error: `会话 ${input.resumeSessionId} 归属设备与目标设备「${target.machineName}」不匹配`,
                            code: 'resume_machine_mismatch',
                        });
                    }
                } else {
                    canResume = true;
                }
            } else if (input.resumeOnly) {
                return reply.code(400).send({
                    error: 'resumeOnly 模式必须提供 resumeSessionId',
                    code: 'invalid_request',
                });
            }

            // Only authenticated CLI/daemon tokens (`session` / `device`) represent a real Hub orchestrator;
            // browser `web` tokens stay fail-closed `'interactive'` for non-admin accounts.
            const workerSessionRole: PolicySessionRole = (verified.kind === 'session' || verified.kind === 'device')
                ? 'worker'
                : 'interactive';

            // Shared-device path (multi-account granted host, or any session-scoped caller)
            if (target.kind === 'shared' || verified.kind === 'session') {
                if (canResume && input.resumeSessionId) {
                    try {
                        const woken = await deps.resumeSharedWorker({
                            actorId: verified.userId,
                            hubSessionId: input.hubSessionId,
                            sessionId: input.resumeSessionId,
                            machineId: target.machineId,
                            modelMode: input.model,
                            effortLevel: input.effort,
                            permissionMode: input.permissionMode,
                            sessionRole: workerSessionRole,
                        });
                        return {
                            type: 'success',
                            sessionId: woken.sessionId,
                            machineId: target.machineId,
                            machineName: target.machineName,
                            resumed: true,
                        };
                    } catch (err) {
                        if (err instanceof AccessError) {
                            // Fall through to fresh spawn when the old shared run is gone (`not_found`)
                            // or its old host/engine was revoked (`device_forbidden` / `engine_forbidden`)
                            // and !resumeOnly, so live policy changes self-heal onto the newly authorized target.
                            // Never fall through on timeout/start_in_progress/concurrency_limit/hub_mismatch/model_forbidden.
                            const canFallbackFresh = !input.resumeOnly && (
                                err.code === 'not_found'
                                || err.code === 'device_forbidden'
                                || err.code === 'engine_forbidden'
                            );
                            if (!canFallbackFresh) {
                                return sendAccessError(reply, err);
                            }
                        } else {
                            log({ module: 'lmc-orchestration', level: 'error' }, `Shared worker resume failed for ${input.resumeSessionId}: ${err instanceof Error ? err.message : String(err)}`);
                            return reply.code(502).send({
                                error: '共享设备唤醒失败，请确认设备在线后重试',
                                code: 'resume_failed',
                            });
                        }
                    }
                }
                if (input.resumeOnly) {
                    return reply.code(409).send({
                        error: '未能唤醒目标共享设备执行单元',
                        code: 'resume_failed',
                    });
                }
                if (input.isolation === 'worktree') {
                    return reply.code(400).send({
                        error: '跨机共享宿主机暂不支持 worktree 隔离分支，请改用 shared 模式或在同一宿主机使用 worktree',
                        code: 'worktree_unsupported',
                    });
                }
                const created = await deps.createSharedWorker({
                    actorId: verified.userId,
                    machineId: target.machineId,
                    engine: input.agent,
                    title: input.title,
                    project: hub.sharedProject,
                    modelMode: input.model,
                    effortLevel: input.effort,
                    permissionMode: input.permissionMode,
                    hubSessionId: input.hubSessionId,
                    requestId: input.requestId || `orch-${randomUUID()}`,
                    sessionRole: workerSessionRole,
                });
                return {
                    type: 'success',
                    sessionId: created.sessionId,
                    machineId: target.machineId,
                    machineName: target.machineName,
                    resumed: false,
                };
            }

            // Owner's own machine direct encrypted daemon RPC path
            if (account.role && account.role !== 'admin') {
                assertModelSelectionAllowed({
                    role: account.role,
                    policy: resolveEffectiveMemberPolicy(verified.userId, account.role),
                    engine: input.agent,
                    modelMode: input.model,
                    effortLevel: input.effort,
                    fastMode: null,
                    sessionRole: workerSessionRole,
                });
            }
            if (!target.hasEncryptionKey) {
                return reply.code(409).send({
                    error: '目标设备密钥版本不支持服务端直连拉起，将回退到前端中继',
                    code: 'account_key_unavailable',
                });
            }

            const executeOwnerLaunch = async (): Promise<OwnerDedupeOutcome> => {
                if (canResume && input.resumeSessionId) {
                    const resumeBudgetMs = Math.min(RESUME_STEP_CAP_MS, Math.max(MIN_SPAWN_REMAINING_MS, deadline - nowFn()));
                    let resumeResponse: Record<string, unknown> | null = null;
                    try {
                        resumeResponse = await deps.callOwnerMachineRpc(
                            target.ownerId,
                            target.machineId,
                            'resume-happy-session',
                            {
                                sessionId: input.resumeSessionId,
                                model: input.model,
                                effort: input.effort,
                                ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
                            },
                            resumeBudgetMs,
                        );
                    } catch (err) {
                        // Never fall through to fresh spawn on transport/timeout/offline errors:
                        // the daemon may still finish resuming and cause duplicate live workers.
                        if (err instanceof AccessError) {
                            return {
                                status: err.status,
                                body: { error: err.message, code: err.code, ...(err.details ?? {}) },
                            };
                        }
                        log({ module: 'lmc-orchestration', level: 'error' }, `Owner remote resume RPC error for ${input.resumeSessionId}: ${err instanceof Error ? err.message : String(err)}`);
                        return {
                            status: 502,
                            body: { error: '远程唤醒执行单元失败，请检查目标设备状态后重试', code: 'resume_failed' },
                        };
                    }
                    if (resumeResponse?.type === 'success' && typeof resumeResponse.sessionId === 'string') {
                        return {
                            status: 200,
                            body: {
                                type: 'success',
                                sessionId: resumeResponse.sessionId,
                                machineId: target.machineId,
                                machineName: target.machineName,
                                resumed: true,
                            },
                        };
                    }
                    const rawResumeErr = extractRawRpcError(resumeResponse);
                    const limitHit = extractConcurrencyLimitError(rawResumeErr);
                    if (limitHit) {
                        return {
                            status: 409,
                            body: {
                                error: limitHit.message,
                                code: 'concurrency_limit',
                                ...(limitHit.scope
                                    ? { concurrency: { scope: limitHit.scope, current: limitHit.current, limit: limitHit.limit } }
                                    : {}),
                            },
                        };
                    }
                    if (input.resumeOnly) {
                        if (rawResumeErr) {
                            log({ module: 'lmc-orchestration', level: 'warn' }, `Owner remote resume declined for ${input.resumeSessionId}: ${rawResumeErr}`);
                        }
                        return {
                            status: 409,
                            body: {
                                error: sanitizeClientError(rawResumeErr, '目标设备未能唤醒该执行单元'),
                                code: 'resume_failed',
                            },
                        };
                    }
                    // Definitive non-concurrency daemon refusal (e.g. session no longer tracked on daemon) -> fall through to fresh spawn.
                }

                const remainingForSpawn = deadline - nowFn();
                if (remainingForSpawn < MIN_SPAWN_REMAINING_MS) {
                    return {
                        status: 504,
                        body: { error: '跨机拉起执行单元超时，请确认目标设备状态后重试', code: 'rpc_timeout' },
                    };
                }

                const spawnPayload: Record<string, unknown> = {
                    directory: input.directory,
                    agent: input.agent,
                    approvedNewDirectoryCreation: false,
                    modelMode: input.model,
                    effortLevel: input.effort,
                    ...(input.permissionMode ? { permissionMode: input.permissionMode } : {}),
                    hubSessionId: input.hubSessionId,
                    title: input.title,
                    ...(input.isolation === 'worktree'
                        ? {
                            isolation: 'worktree',
                            ...(input.worktreeBranch ? { worktreeBranch: input.worktreeBranch } : {}),
                            ...(input.worktreeName ? { worktreeName: input.worktreeName } : {}),
                        }
                        : {}),
                };
                const spawnResponse = await deps.callOwnerMachineRpc(
                    target.ownerId,
                    target.machineId,
                    'spawn-happy-session',
                    spawnPayload,
                    remainingForSpawn,
                );

                if (spawnResponse?.type === 'success' && typeof spawnResponse.sessionId === 'string') {
                    return {
                        status: 200,
                        body: {
                            type: 'success',
                            sessionId: spawnResponse.sessionId,
                            machineId: target.machineId,
                            machineName: target.machineName,
                            resumed: false,
                            directory: typeof spawnResponse.directory === 'string' ? spawnResponse.directory : input.directory,
                            ...(typeof spawnResponse.worktreeBranch === 'string' ? { worktreeBranch: spawnResponse.worktreeBranch } : {}),
                            ...(typeof spawnResponse.worktreeHeadSha === 'string' ? { worktreeHeadSha: spawnResponse.worktreeHeadSha } : {}),
                            ...(typeof spawnResponse.worktreeSetupSummary === 'string' ? { worktreeSetupSummary: spawnResponse.worktreeSetupSummary } : {}),
                        },
                    };
                }
                if (spawnResponse?.type === 'requestToApproveDirectoryCreation') {
                    const dir = typeof spawnResponse.directory === 'string' ? spawnResponse.directory : input.directory;
                    return {
                        status: 409,
                        body: {
                            error: `目标设备「${target.machineName}」上不存在目录 ${dir}`,
                            code: 'directory_unavailable',
                        },
                    };
                }
                const rawSpawnErr = extractRawRpcError(spawnResponse);
                const limitHit = extractConcurrencyLimitError(rawSpawnErr);
                if (limitHit) {
                    return {
                        status: 409,
                        body: {
                            error: limitHit.message,
                            code: 'concurrency_limit',
                            ...(limitHit.scope
                                ? { concurrency: { scope: limitHit.scope, current: limitHit.current, limit: limitHit.limit } }
                                : {}),
                        },
                    };
                }
                if (rawSpawnErr) {
                    log({ module: 'lmc-orchestration', level: 'warn' }, `Owner remote spawn failed on ${target.machineId}: ${rawSpawnErr}`);
                }
                return {
                    status: 409,
                    body: {
                        error: sanitizeClientError(rawSpawnErr, '目标设备未能创建执行单元'),
                        code: 'spawn_failed',
                    },
                };
            };

            // Owner-path idempotency: coalesce duplicate retries carrying the same requestId.
            let outcome: OwnerDedupeOutcome;
            if (input.requestId) {
                const dedupeKey = `${verified.userId}:${input.hubSessionId}:${input.requestId}`;
                const now = nowFn();
                pruneDedupe(now);
                const existing = ownerDedupe.get(dedupeKey);
                if (existing && existing.expiresAt > now) {
                    outcome = await existing.promise;
                } else {
                    const pending = executeOwnerLaunch();
                    ownerDedupe.set(dedupeKey, { expiresAt: now + OWNER_DEDUPE_TTL_MS, promise: pending });
                    try {
                        outcome = await pending;
                        // Keep successful launches AND 504 timeouts cached for TTL so a retry after timeout
                        // cannot trigger a duplicate spawn while the daemon may still be finishing.
                        if (outcome.status !== 200 && outcome.status !== 504) {
                            ownerDedupe.delete(dedupeKey);
                        }
                    } catch (err) {
                        ownerDedupe.delete(dedupeKey);
                        throw err;
                    }
                }
            } else {
                outcome = await executeOwnerLaunch();
            }

            return reply.code(outcome.status).send(outcome.body);
        } catch (error) {
            if (error instanceof AccessError) {
                return sendAccessError(reply, error);
            }
            const message = error instanceof Error ? error.message : String(error);
            if (message === 'Account key unavailable') {
                return reply.code(409).send({
                    error: '当前账号不支持服务端直连拉起，将回退到前端中继',
                    code: 'account_key_unavailable',
                });
            }
            log({ module: 'lmc-orchestration', level: 'error' }, `Unexpected orchestration spawn error: ${message}`);
            return reply.code(500).send({
                error: '跨机创建执行单元失败，请稍后重试',
                code: 'internal_error',
            });
        }
    });
}
