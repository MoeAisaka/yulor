import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
    ACTION_DIGEST_HEX_RE,
    AgentPersonaIconSchema,
    MISSION_HOOK_COVERAGE_MATRIX,
    MISSION_ID_RE,
    MissionAutonomyLevelSchema,
    MissionBudgetSchema,
    MissionEngineSchema,
    MissionHandoffSnapshotSchema,
    MissionHookRuleSchema,
    MissionIsolationTierSchema,
    MissionPacingPolicySchema,
    MissionPauseReasonSchema,
    MissionScheduleConfigSchema,
    MissionWorkspaceModeSchema,
    type AutopilotMission,
} from 'lmc-wire';
import { AccessError, isFullAdmin } from '../access/policy';
import { isPendingApprovalBlocked } from '../access/pendingApproval';
import { readSessionCookies } from '../sessionCookies';
import { managedMissionHooksStore } from './hooksStore';
import { missionStore } from './store';
import { withDelegateBackoff } from './pacingScheduler';

export interface ResolvedMissionSessionBinding {
    sessionId: string;
    engine?: 'claude' | 'codex' | 'agy';
    model?: string;
    machineId?: string;
    path?: string;
    isWorker?: boolean;
    isGroupBot?: boolean;
    metadataUnreadable?: boolean;
    hasDispatchedWorker?: boolean;
}

export interface MissionRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: any } | null>;
    loadAccount: (userId: string) => Promise<{ id: string; role: string; enabled: boolean } | null>;
    verifySessionOwnership?: (accountId: string, sessionId: string) => Promise<boolean>;
    /** Resolves an account-owned Hub session's live binding (engine/model/machineId/path/role) for `current_session` missions. */
    resolveSessionBinding?: (accountId: string, sessionId: string) => Promise<ResolvedMissionSessionBinding | null>;
    listSourceRuns?: (sessionId: string) => readonly { sourceSessionId?: string | null; triggeredByAccountId?: string | null; status: string }[];
    /** Best-effort notification hook when a mission parks on Red-Gate `awaiting_approval`. */
    onApprovalParked?: (input: { accountId: string; mission: AutopilotMission }) => Promise<void> | void;
    /** Best-effort hook when a pending Red-Gate approval is settled via Web (approve/reject/cancel). */
    onApprovalResolved?: (input: { accountId: string; missionId: string; approvalId: string; action: 'approved' | 'rejected' | 'cancelled' }) => void;
}

const createDraftBodySchema = z.object({
    title: z.string().min(1).max(160),
    goal: z.string().min(1).max(4000),
    agentName: z.string().max(32).nullable().optional(),
    agentRole: z.string().max(24).nullable().optional(),
    agentIcon: AgentPersonaIconSchema.nullable().optional(),
    autonomyLevel: MissionAutonomyLevelSchema.optional(),
    isolationTier: MissionIsolationTierSchema.optional(),
    engine: MissionEngineSchema.optional(),
    workspaceMode: MissionWorkspaceModeSchema.optional(),
    model: z.string().max(128).optional(),
    machineId: z.string().max(128).optional(),
    sessionId: z.string().min(1).max(128).optional(),
    projectKey: z.string().max(64).optional(),
    repoPath: z.string().max(512).optional(),
    worktreePath: z.string().max(512).optional(),
    branch: z.string().max(128).optional(),
    budget: MissionBudgetSchema.partial().optional(),
    pacing: MissionPacingPolicySchema.partial().optional(),
    schedule: MissionScheduleConfigSchema.partial().optional(),
    requireCrossModelReview: z.boolean().optional(),
    createdByChannel: z.enum(['web', 'dingtalk_dm', 'session', 'api']).optional(),
}).strict();

const sessionDraftBodySchema = z.object({
    title: z.string().min(1).max(160),
    goal: z.string().min(1).max(4000),
    agentName: z.string().max(32).nullable().optional(),
    agentRole: z.string().max(24).nullable().optional(),
    agentIcon: AgentPersonaIconSchema.nullable().optional(),
    autonomyLevel: z.enum(['conservative', 'balanced']).optional(),
    engine: MissionEngineSchema.optional(),
    model: z.string().max(128).optional(),
    machineId: z.string().max(128).optional(),
    sessionId: z.string().min(1).max(128).optional(),
    worktreePath: z.string().max(512).optional(),
    repoPath: z.string().max(512).optional(),
    branch: z.string().max(128).optional(),
    budget: z.object({
        maxTurns: z.number().int().min(1).max(500).optional(),
        maxTotalTokens: z.number().int().min(10_000).max(50_000_000).optional(),
        maxActiveWallMinutes: z.number().int().min(5).max(1_440).optional(),
    }).strict().optional(),
    requireCrossModelReview: z.boolean().optional(),
}).strict();

const approveRejectBodySchema = z.object({
    approvalId: z.string().regex(MISSION_ID_RE),
    note: z.string().max(500).optional(),
}).strict();

const pauseBodySchema = z.object({
    reason: z.enum(['user_paused', 'user_takeover']).optional(),
}).strict();

const resumeBodySchema = z.object({
    note: z.string().max(500).optional(),
    acknowledgeUnknownOutcome: z.boolean().optional(),
}).strict();

const budgetPatchBodySchema = z.object({
    maxTurns: z.number().int().min(1).max(500).optional(),
    maxTotalTokens: z.number().int().min(10_000).max(50_000_000).optional(),
    maxActiveWallMinutes: z.number().int().min(5).max(1_440).optional(),
}).strict();

const gatePolicyPatchBodySchema = z.object({
    autonomyLevel: MissionAutonomyLevelSchema.optional(),
    requireCrossModelReview: z.boolean().optional(),
    pacing: MissionPacingPolicySchema.partial().optional(),
}).strict();

const personaPatchBodySchema = z.object({
    agentName: z.string().max(32).nullable().optional(),
    agentRole: z.string().max(24).nullable().optional(),
    agentIcon: AgentPersonaIconSchema.nullable().optional(),
}).strict();

const leaseAcquireBodySchema = z.object({
    daemonInstanceId: z.string().min(4).max(128),
    machineId: z.string().min(1).max(128),
    sessionId: z.string().min(1).max(128).optional(),
    hostAttestedIsolationTier: MissionIsolationTierSchema.optional(),
    leaseTtlMs: z.number().int().min(15_000).max(300_000).optional(),
}).strict();

const leaseRenewBodySchema = z.object({
    daemonInstanceId: z.string().min(4).max(128),
    expectedEpoch: z.number().int().positive(),
    leaseTtlMs: z.number().int().min(15_000).max(300_000).optional(),
}).strict();

const parkApprovalBodySchema = z.object({
    daemonInstanceId: z.string().min(4).max(128),
    expectedEpoch: z.number().int().positive(),
    approvalId: z.string().regex(MISSION_ID_RE),
    toolName: z.string().min(1).max(128),
    reason: z.string().min(1).max(500),
    actionDigest: z.string().regex(ACTION_DIGEST_HEX_RE),
    displaySummary: z.string().min(1).max(512),
    displayArgs: z.record(z.string(), z.unknown()).optional(),
    targetRef: z.string().max(256).optional(),
    diffPreview: z.string().max(2048).optional(),
    executionMode: z.enum(['control_plane_git', 'tool_grant']).optional(),
    expiresInMs: z.number().int().min(60_000).max(7 * 24 * 3600_000).optional(),
}).strict();

const grantBeginBodySchema = z.object({
    daemonInstanceId: z.string().min(4).max(128),
    expectedEpoch: z.number().int().positive(),
    approvalId: z.string().regex(MISSION_ID_RE),
    actionDigest: z.string().regex(ACTION_DIGEST_HEX_RE),
}).strict();

const grantCompleteBodySchema = z.object({
    daemonInstanceId: z.string().min(4).max(128),
    expectedEpoch: z.number().int().positive(),
    approvalId: z.string().regex(MISSION_ID_RE),
    remoteCheckNote: z.string().max(1024).optional(),
}).strict();

const checkpointSyncBodySchema = z.object({
    daemonInstanceId: z.string().min(4).max(128),
    expectedEpoch: z.number().int().positive(),
    sessionId: z.string().max(128).optional(),
    worktreePath: z.string().max(512).optional(),
    branch: z.string().max(128).optional(),
    baselineCheckpointId: z.string().max(128).optional(),
    lastCheckpointId: z.string().max(128).optional(),
    lastOutput: z.string().max(4096).optional(),
    deltaTurns: z.number().int().nonnegative().max(100).optional(),
    deltaTokens: z.number().int().nonnegative().max(10_000_000).optional(),
    deltaActiveWallMs: z.number().int().nonnegative().max(86_400_000).optional(),
    modifiedTestFiles: z.array(z.string().max(300)).max(200).optional(),
    handoffSnapshot: MissionHandoffSnapshotSchema.optional(),
    journalEntry: z.object({
        kind: z.string().min(1).max(64),
        summary: z.string().max(500),
        sessionId: z.string().max(128).optional(),
        checkpointId: z.string().max(128).optional(),
        approvalId: z.string().max(128).optional(),
    }).strict().optional(),
}).strict();

const replaceManagedHooksBodySchema = z.object({
    hooks: z.array(MissionHookRuleSchema).max(50),
}).strict();

const pacingCheckBodySchema = z.object({
    daemonInstanceId: z.string().min(4).max(128),
    expectedEpoch: z.number().int().positive(),
    subscriptionFingerprint: z.string().min(1).max(128).optional(),
    activeHumanSessionsOnSlot: z.number().int().nonnegative().max(1000).optional(),
    consecutiveTurns: z.number().int().nonnegative().max(1000).optional(),
    poolLoadRatio: z.number().min(0).max(1).optional(),
    timeZone: z.string().max(64).optional(),
}).strict();

const transitionBodySchema = z.object({
    daemonInstanceId: z.string().min(4).max(128),
    expectedEpoch: z.number().int().positive(),
    nextStatus: z.enum(['waiting_quota', 'waiting_schedule', 'blocked', 'completed', 'paused']),
    pauseReason: MissionPauseReasonSchema.optional(),
    blockedReason: z.string().max(500).optional(),
    nextWakeAt: z.number().int().positive().optional(),
    lastOutput: z.string().max(4096).optional(),
    summary: z.string().max(500).optional(),
}).strict();

const wakeBodySchema = z.object({
    source: z.literal('schedule').optional(),
}).strict();

const WEBHOOK_RATE_WINDOW_MS = 60_000;
const WEBHOOK_MAX_ATTEMPTS_PER_WINDOW = 30;

function bearerToken(req: FastifyRequest): string {
    const auth = req.headers.authorization;
    return typeof auth === 'string' && auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
}

function isGroupBotToken(verified: { kind: string; extras?: any }): boolean {
    return verified.kind === 'session' && verified.extras?.botMode === 'group';
}

export function registerMissionRoutes(app: FastifyInstance<any, any, any, any>, deps: MissionRouteDeps): void {
    app.register(async (scope) => {
        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({
                    error: error.issues[0]?.message || '任务参数格式无效',
                    code: 'invalid_input',
                });
            }
            return reply.code(500).send({ error: '任务控制面操作失败', code: 'mission_error' });
        });

        /**
         * CSRF + Web-session-only gate for all human mission control & Red-Gate approval endpoints.
         * Explicitly rejects `device` tokens (disk `access.key`), `session-scoped` tokens, group bots,
         * and any cross-origin or cookie-without-Origin requests.
         */
        const requireWebControlAuth = async (req: FastifyRequest) => {
            const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
            if (reqOrigin && reqOrigin !== deps.origin) {
                throw new AccessError(403, 'invalid_origin', '请求来源与控制面源站不匹配');
            }

            let rawToken = bearerToken(req);
            let usedCookie = false;
            if (!rawToken) {
                const cookies = readSessionCookies(req.headers.cookie);
                if (cookies.length > 0) {
                    // Cookie-authenticated state-changing requests MUST present an exact matching Origin header.
                    if (reqOrigin !== deps.origin) {
                        throw new AccessError(403, 'csrf_origin_required', '浏览器会话控制操作需要同源 Origin 校验');
                    }
                    rawToken = cookies[cookies.length - 1];
                    usedCookie = true;
                }
            }

            const verified = await deps.verifyToken(rawToken);
            if (!verified) {
                throw new AccessError(401, 'unauthorized', '请先登录 Yulor 网页账号');
            }
            if (verified.kind !== 'web') {
                throw new AccessError(403, 'web_required', '自主任务启动与红灯审批仅限已登录的 Yulor 网页会话执行');
            }
            const account = await deps.loadAccount(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号不可用或登录已失效');
            }
            if (await isPendingApprovalBlocked(account.id, async () => account.role)) {
                throw new AccessError(403, 'account_pending_approval', '账号待管理员审批');
            }
            return { account, usedCookie };
        };

        /** Read & draft-creation auth (`web` or `device` only — never group bot or session-scoped). */
        const requireOwnerOrWebAuth = async (req: FastifyRequest, requireOriginOnCookie = false) => {
            const reqOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
            if (reqOrigin && reqOrigin !== deps.origin) {
                throw new AccessError(403, 'invalid_origin', '请求来源无效');
            }
            let rawToken = bearerToken(req);
            if (!rawToken) {
                const cookies = readSessionCookies(req.headers.cookie);
                if (cookies.length > 0) {
                    if (requireOriginOnCookie && reqOrigin !== deps.origin) {
                        throw new AccessError(403, 'csrf_origin_required', '浏览器会话写入操作需要同源 Origin 校验');
                    }
                    rawToken = cookies[cookies.length - 1];
                }
            }
            const verified = await deps.verifyToken(rawToken);
            if (!verified) {
                throw new AccessError(401, 'unauthorized', '请先登录');
            }
            if (isGroupBotToken(verified) || (verified.kind !== 'web' && verified.kind !== 'device')) {
                throw new AccessError(403, 'forbidden_token_kind', '当前令牌类型无权访问自主任务列表或创建草稿');
            }
            const account = await deps.loadAccount(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号不可用');
            }
            if (await isPendingApprovalBlocked(account.id, async () => account.role)) {
                throw new AccessError(403, 'account_pending_approval', '账号待管理员审批');
            }
            return { account, tokenKind: verified.kind };
        };

        /** Host daemon / mission-bound session runtime auth (never group bots; never grants approval power). */
        const requireRuntimeAuth = async (req: FastifyRequest) => {
            const rawToken = bearerToken(req);
            const verified = await deps.verifyToken(rawToken);
            if (!verified) {
                throw new AccessError(401, 'unauthorized', '设备或会话授权无效');
            }
            if (isGroupBotToken(verified)) {
                throw new AccessError(403, 'group_bot_forbidden', '群聊机器人禁止访问自主任务接口');
            }
            if (verified.kind !== 'device' && verified.kind !== 'session') {
                throw new AccessError(403, 'runtime_token_required', '该接口仅限宿主机运行端调用');
            }
            const account = await deps.loadAccount(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号不可用');
            }
            if (await isPendingApprovalBlocked(account.id, async () => account.role)) {
                throw new AccessError(403, 'account_pending_approval', '账号待管理员审批');
            }
            return { account, tokenKind: verified.kind, extras: verified.extras };
        };

        // --- Managed Deterministic Lifecycle Hooks & Honest Coverage Matrix ---
        // Registered BEFORE `/v1/lmc/missions/:id` so static paths take precedence.
        scope.get('/v1/lmc/missions/hooks/coverage', async (req) => {
            const rawToken = bearerToken(req);
            const verified = rawToken ? await deps.verifyToken(rawToken) : null;
            if (verified && isGroupBotToken(verified)) {
                throw new AccessError(403, 'group_bot_forbidden', '群聊机器人禁止访问自主任务钩子接口');
            }
            if (verified?.kind === 'session') {
                await requireRuntimeAuth(req);
            } else {
                await requireOwnerOrWebAuth(req);
            }
            return {
                ok: true,
                coverageMatrix: MISSION_HOOK_COVERAGE_MATRIX,
            };
        });

        scope.get('/v1/lmc/missions/hooks', async (req) => {
            const rawToken = bearerToken(req);
            const verified = rawToken ? await deps.verifyToken(rawToken) : null;
            if (verified && isGroupBotToken(verified)) {
                throw new AccessError(403, 'group_bot_forbidden', '群聊机器人禁止访问自主任务钩子接口');
            }
            if (verified?.kind === 'session') {
                await requireRuntimeAuth(req);
            } else {
                await requireOwnerOrWebAuth(req);
            }
            const data = managedMissionHooksStore.listManagedHooks();
            return {
                ok: true,
                hooks: data.hooks,
                updatedAt: data.updatedAt,
                updatedBy: data.updatedBy,
                coverageMatrix: MISSION_HOOK_COVERAGE_MATRIX,
            };
        });

        scope.put('/v1/lmc/missions/hooks', async (req) => {
            const { account } = await requireWebControlAuth(req);
            if (!isFullAdmin(account.role)) {
                throw new AccessError(403, 'admin_required', '仅主管理员可在网页会话中修改团队托管生命周期钩子');
            }
            const body = replaceManagedHooksBodySchema.parse(req.body ?? {});
            const saved = managedMissionHooksStore.replaceManagedHooks(account.id, body.hooks);
            return {
                ok: true,
                hooks: saved.hooks,
                updatedAt: saved.updatedAt,
                updatedBy: saved.updatedBy,
                coverageMatrix: MISSION_HOOK_COVERAGE_MATRIX,
            };
        });

        // --- Optional Morning Brief (must be registered BEFORE `/v1/lmc/missions/:id`) ---
        scope.get('/v1/lmc/missions/morning-brief', async (req) => {
            const { account } = await requireOwnerOrWebAuth(req);
            const rawHours = Number((req.query as Record<string, unknown> | undefined)?.windowHours ?? 24);
            const windowHours = Number.isFinite(rawHours) ? rawHours : 24;
            return { ok: true, brief: missionStore.buildMorningBrief(account.id, windowHours) };
        });

        // --- In-Chat Session-Scoped Read & Draft Proposal (registered BEFORE `/v1/lmc/missions/:id`) ---
        scope.get('/v1/lmc/missions/by-session/:sessionId', async (req) => {
            const { sessionId } = req.params as { sessionId: string };
            const cleanSid = typeof sessionId === 'string' ? sessionId.trim() : '';
            if (!cleanSid || cleanSid.length > 128) {
                throw new AccessError(400, 'invalid_session_id', '会话 ID 无效');
            }
            const rawToken = bearerToken(req);
            const verified = rawToken ? await deps.verifyToken(rawToken) : null;
            if (verified && isGroupBotToken(verified)) {
                throw new AccessError(403, 'group_bot_forbidden', '群聊机器人禁止访问自主任务接口');
            }
            if (verified?.kind === 'session') {
                const { account, extras } = await requireRuntimeAuth(req);
                const callerSessionId = typeof extras?.sessionId === 'string' ? extras.sessionId : undefined;
                if (!callerSessionId || callerSessionId !== cleanSid) {
                    throw new AccessError(403, 'mission_session_mismatch', '当前会话无权读取其他会话的自主任务');
                }
                return { ok: true, mission: missionStore.getLatestForSession(account.id, cleanSid) };
            }
            const { account } = await requireOwnerOrWebAuth(req);
            return { ok: true, mission: missionStore.getLatestForSession(account.id, cleanSid) };
        });

        const resolveOwnedHubSession = async (
            accountId: string,
            sessionId: string,
        ): Promise<ResolvedMissionSessionBinding | null> => {
            if (deps.resolveSessionBinding) {
                const binding = await deps.resolveSessionBinding(accountId, sessionId);
                if (!binding) {
                    throw new AccessError(404, 'session_not_found', '目标会话不存在或不属于当前账号');
                }
                if (binding.metadataUnreadable) {
                    throw new AccessError(409, 'session_metadata_unreadable', '无法读取目标会话元数据，请刷新会话后重试');
                }
                if (binding.isGroupBot) {
                    throw new AccessError(403, 'group_bot_forbidden', '群聊机器人会话不可挂载自主任务');
                }
                if (binding.isWorker) {
                    throw new AccessError(400, 'worker_session_not_supported', '自主任务需挂载在中枢会话上，不能挂载在子 Worker 会话中');
                }
                return binding;
            }
            if (deps.verifySessionOwnership) {
                const owned = await deps.verifySessionOwnership(accountId, sessionId);
                if (!owned) {
                    throw new AccessError(404, 'session_not_found', '目标会话不存在或不属于当前账号');
                }
            }
            return null;
        };

        const resolveCurrentSessionModel = (
            binding: ResolvedMissionSessionBinding | null,
            bodyEngine: 'claude' | 'codex' | 'agy' | undefined,
            bodyModel: string | undefined,
        ): string | undefined => {
            if (binding?.model) return binding.model;
            if (binding?.engine && bodyEngine && bodyEngine !== binding.engine) return undefined;
            return bodyModel;
        };

        scope.post('/v1/lmc/missions/session-draft', { bodyLimit: 16 * 1024 }, async (req, reply) => {
            const body = sessionDraftBodySchema.parse(req.body ?? {});
            const rawToken = bearerToken(req);
            const verified = rawToken ? await deps.verifyToken(rawToken) : null;
            if (verified && isGroupBotToken(verified)) {
                throw new AccessError(403, 'group_bot_forbidden', '群聊机器人禁止提议自主任务');
            }
            if (verified?.kind === 'session') {
                const { account, extras } = await requireRuntimeAuth(req);
                const callerSessionId = typeof extras?.sessionId === 'string' ? extras.sessionId.trim() : '';
                if (!callerSessionId) {
                    throw new AccessError(403, 'session_binding_required', '会话令牌缺少有效会话绑定');
                }
                if (body.sessionId && body.sessionId !== callerSessionId) {
                    throw new AccessError(403, 'mission_session_mismatch', '会话令牌仅可为当前会话创建持续推进草稿');
                }
                const binding = await resolveOwnedHubSession(account.id, callerSessionId);
                const callerMachineId = typeof extras?.machineId === 'string' && extras.machineId.trim()
                    ? extras.machineId.trim()
                    : (binding?.machineId ?? body.machineId);
                const resolvedPath = binding?.path ?? body.worktreePath;
                const mission = missionStore.upsertSessionDraft(account.id, {
                    ...body,
                    sessionId: callerSessionId,
                    engine: binding?.engine ?? body.engine,
                    model: resolveCurrentSessionModel(binding, body.engine, body.model),
                    machineId: binding?.machineId ?? callerMachineId,
                    ...(resolvedPath ? { worktreePath: resolvedPath, repoPath: body.repoPath ?? resolvedPath } : {}),
                    workspaceMode: 'current_session',
                    createdByChannel: 'session',
                });
                return reply.code(201).send({ ok: true, mission });
            }
            const { account, tokenKind } = await requireOwnerOrWebAuth(req, true);
            if (!body.sessionId) {
                throw new AccessError(400, 'invalid_input', '必须提供有效会话 ID');
            }
            const binding = await resolveOwnedHubSession(account.id, body.sessionId);
            const resolvedPath = binding?.path ?? body.worktreePath;
            const mission = missionStore.upsertSessionDraft(account.id, {
                ...body,
                sessionId: body.sessionId,
                engine: binding?.engine ?? body.engine,
                model: resolveCurrentSessionModel(binding, body.engine, body.model),
                machineId: binding?.machineId ?? body.machineId,
                ...(resolvedPath ? { worktreePath: resolvedPath, repoPath: body.repoPath ?? resolvedPath } : {}),
                workspaceMode: 'current_session',
                createdByChannel: tokenKind === 'web' ? 'web' : 'session',
            });
            return reply.code(201).send({ ok: true, mission });
        });

        // --- Read & Draft creation ---
        scope.get('/v1/lmc/missions', async (req) => {
            const { account } = await requireOwnerOrWebAuth(req);
            return { ok: true, missions: missionStore.listForAccount(account.id) };
        });

        scope.get('/v1/lmc/missions/:id', async (req) => {
            const rawToken = bearerToken(req);
            const verified = rawToken ? await deps.verifyToken(rawToken) : null;
            const { id } = req.params as { id: string };
            if (verified && isGroupBotToken(verified)) {
                throw new AccessError(403, 'group_bot_forbidden', '群聊机器人禁止访问自主任务接口');
            }
            if (verified?.kind === 'session') {
                const { account, extras } = await requireRuntimeAuth(req);
                const mission = missionStore.getForAccount(account.id, id);
                if (!mission) throw new AccessError(404, 'mission_not_found', '未找到对应任务');
                const callerSessionId = typeof extras?.sessionId === 'string' ? extras.sessionId : undefined;
                const callerMachineId = typeof extras?.machineId === 'string' ? extras.machineId : undefined;
                if (!callerSessionId || !mission.sessionId || mission.sessionId !== callerSessionId) {
                    throw new AccessError(403, 'session_scope_mismatch', '会话令牌仅可读取绑定到本会话的自主任务');
                }
                if (callerMachineId && mission.machineId && mission.machineId !== callerMachineId) {
                    throw new AccessError(403, 'machine_scope_mismatch', '会话令牌不可跨机器读取其他自主任务');
                }
                return { ok: true, mission };
            }
            const { account } = await requireOwnerOrWebAuth(req);
            const mission = missionStore.getForAccount(account.id, id);
            if (!mission) throw new AccessError(404, 'mission_not_found', '未找到对应任务');
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions', { bodyLimit: 64 * 1024 }, async (req) => {
            const { account, tokenKind } = await requireOwnerOrWebAuth(req, true);
            const body = createDraftBodySchema.parse(req.body ?? {});
            const channel: 'web' | 'dingtalk_dm' | 'api' = tokenKind === 'web'
                ? 'web'
                : (body.createdByChannel === 'dingtalk_dm' ? 'dingtalk_dm' : 'api');
            let binding: ResolvedMissionSessionBinding | null = null;
            if (body.workspaceMode === 'current_session') {
                if (!body.sessionId) {
                    throw new AccessError(400, 'invalid_input', '挂载中枢会话模式必须指定目标会话');
                }
                binding = await resolveOwnedHubSession(account.id, body.sessionId);
            } else if (body.sessionId) {
                binding = await resolveOwnedHubSession(account.id, body.sessionId);
            }
            const isCurrentSession = body.workspaceMode === 'current_session';
            const resolvedPath = isCurrentSession ? (binding?.path ?? body.worktreePath) : body.worktreePath;
            const resolvedModel = isCurrentSession
                ? resolveCurrentSessionModel(binding, body.engine, body.model)
                : (body.model ?? binding?.model);
            const mission = missionStore.createDraft(account.id, {
                ...body,
                ...(binding?.engine ? { engine: isCurrentSession ? binding.engine : (body.engine ?? binding.engine) } : {}),
                model: resolvedModel,
                machineId: isCurrentSession ? (binding?.machineId ?? body.machineId) : (body.machineId ?? binding?.machineId),
                ...(resolvedPath && isCurrentSession
                    ? { worktreePath: resolvedPath, repoPath: body.repoPath ?? resolvedPath }
                    : {}),
                createdByChannel: channel,
            });
            return { ok: true, mission };
        });

        // --- Strict Web-Session-Only Human Control & Red-Gate Approval Endpoints ---
        scope.post('/v1/lmc/missions/:id/start', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const mission = missionStore.startMission(account.id, id, account.id);
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/approve', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const body = approveRejectBodySchema.parse(req.body ?? {});
            const mission = missionStore.approvePending(account.id, id, account.id, body);
            deps.onApprovalResolved?.({ accountId: account.id, missionId: id, approvalId: body.approvalId, action: 'approved' });
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/reject', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const body = approveRejectBodySchema.parse(req.body ?? {});
            const mission = missionStore.rejectPending(account.id, id, account.id, body);
            deps.onApprovalResolved?.({ accountId: account.id, missionId: id, approvalId: body.approvalId, action: 'rejected' });
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/pause', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const body = pauseBodySchema.parse(req.body ?? {});
            const mission = missionStore.pauseMission(account.id, id, account.id, body.reason ?? 'user_paused');
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/resume', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const body = resumeBodySchema.parse(req.body ?? {});
            const mission = missionStore.resumeMission(account.id, id, account.id, body);
            return { ok: true, mission };
        });

        scope.patch('/v1/lmc/missions/:id/budget', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const body = budgetPatchBodySchema.parse(req.body ?? {});
            const mission = missionStore.updateBudget(account.id, id, body);
            return { ok: true, mission };
        });

        scope.patch('/v1/lmc/missions/:id/gate-policy', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const body = gatePolicyPatchBodySchema.parse(req.body ?? {});
            const mission = missionStore.updateGatePolicy(account.id, id, body);
            return { ok: true, mission };
        });

        scope.patch('/v1/lmc/missions/:id/persona', { bodyLimit: 8 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const body = personaPatchBodySchema.parse(req.body ?? {});
            const mission = missionStore.updatePersona(account.id, id, body);
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/cancel', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const pendingApprovalId = missionStore.listForAccount(account.id).find((m) => m.id === id)?.pendingApproval?.approvalId ?? null;
            const mission = missionStore.cancelMission(account.id, id, account.id);
            if (pendingApprovalId) {
                deps.onApprovalResolved?.({ accountId: account.id, missionId: id, approvalId: pendingApprovalId, action: 'cancelled' });
            }
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/webhook-secret', { bodyLimit: 4 * 1024 }, async (req) => {
            const { account } = await requireWebControlAuth(req);
            const { id } = req.params as { id: string };
            const result = missionStore.rotateWebhookSecret(account.id, id);
            return { ok: true, mission: result.mission, webhookSecret: result.webhookSecret };
        });

        const runtimeBinding = (tokenKind: string, extras: any) => (
            tokenKind === 'session'
                ? {
                    callerMachineId: typeof extras?.machineId === 'string' ? extras.machineId : undefined,
                    callerSessionId: typeof extras?.sessionId === 'string' ? extras.sessionId : undefined,
                }
                : undefined
        );

        // --- Host Daemon / Runtime Lease, Reject-and-Park & Single-Use Grant Execution Endpoints ---
        scope.post('/v1/lmc/missions/:id/lease/acquire', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account, tokenKind, extras } = await requireRuntimeAuth(req);
            const { id } = req.params as { id: string };
            const body = leaseAcquireBodySchema.parse(req.body ?? {});
            if (tokenKind === 'session' && extras?.machineId && body.machineId !== extras.machineId) {
                throw new AccessError(403, 'machine_scope_mismatch', '会话令牌不可跨机器抢占任务租约');
            }
            const mission = missionStore.acquireLease(account.id, id, body, runtimeBinding(tokenKind, extras));
            return { ok: true, mission, serverNowMs: Date.now() };
        });

        scope.post('/v1/lmc/missions/:id/lease/renew', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account, tokenKind, extras } = await requireRuntimeAuth(req);
            const { id } = req.params as { id: string };
            const body = leaseRenewBodySchema.parse(req.body ?? {});
            const mission = missionStore.renewLease(account.id, id, body, runtimeBinding(tokenKind, extras));
            return { ok: true, mission, serverNowMs: Date.now() };
        });

        scope.post('/v1/lmc/missions/:id/park-approval', { bodyLimit: 32 * 1024 }, async (req) => {
            const { account, tokenKind, extras } = await requireRuntimeAuth(req);
            const { id } = req.params as { id: string };
            const body = parkApprovalBodySchema.parse(req.body ?? {});
            const mission = missionStore.parkForApproval(account.id, id, body, Date.now(), runtimeBinding(tokenKind, extras));
            if (deps.onApprovalParked) {
                void Promise.resolve()
                    .then(() => deps.onApprovalParked!({ accountId: account.id, mission }))
                    .catch(() => undefined);
            }
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/grant/begin', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account, tokenKind, extras } = await requireRuntimeAuth(req);
            const { id } = req.params as { id: string };
            const body = grantBeginBodySchema.parse(req.body ?? {});
            const mission = missionStore.beginExecutingGrant(account.id, id, body, runtimeBinding(tokenKind, extras));
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/grant/complete', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account, tokenKind, extras } = await requireRuntimeAuth(req);
            const { id } = req.params as { id: string };
            const body = grantCompleteBodySchema.parse(req.body ?? {});
            const mission = missionStore.completeExecutingGrant(account.id, id, body, runtimeBinding(tokenKind, extras));
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/checkpoint-sync', { bodyLimit: 64 * 1024 }, async (req) => {
            const { account, tokenKind, extras } = await requireRuntimeAuth(req);
            const { id } = req.params as { id: string };
            const body = checkpointSyncBodySchema.parse(req.body ?? {});
            const mission = missionStore.syncRuntimeProgress(account.id, id, body, runtimeBinding(tokenKind, extras));
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/pacing-check', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account, tokenKind, extras } = await requireRuntimeAuth(req);
            const { id } = req.params as { id: string };
            const body = pacingCheckBodySchema.parse(req.body ?? {});
            const binding = runtimeBinding(tokenKind, extras);
            const snapshot = missionStore.getForAccount(account.id, id);
            const sid = snapshot?.workspaceMode === 'current_session' ? snapshot.sessionId : undefined;
            const session = sid && (!binding || binding.callerSessionId === sid) && deps.resolveSessionBinding
                ? await deps.resolveSessionBinding(account.id, sid).catch(() => null) : null;
            // Validate the current lease and runtime after the asynchronous session lookup.
            const result = missionStore.evaluateAndRecordPacing(account.id, id, body, binding);
            const serverNowMs = Date.now();
            const runs = sid && session?.sessionId === sid && !session.hasDispatchedWorker
                ? deps.listSourceRuns?.(sid) ?? [] : [];
            const pacingDecision = withDelegateBackoff(result.pacingDecision, result.mission, session, runs, serverNowMs);
            return { ok: true, mission: result.mission, pacingDecision, serverNowMs };
        });

        scope.post('/v1/lmc/missions/:id/transition', { bodyLimit: 16 * 1024 }, async (req) => {
            const { account, tokenKind, extras } = await requireRuntimeAuth(req);
            const { id } = req.params as { id: string };
            const body = transitionBodySchema.parse(req.body ?? {});
            const mission = missionStore.transitionRuntimeStatus(account.id, id, body, runtimeBinding(tokenKind, extras));
            return { ok: true, mission };
        });

        scope.post('/v1/lmc/missions/:id/wake', { bodyLimit: 4 * 1024 }, async (req) => {
            const { account, tokenKind, extras } = await requireRuntimeAuth(req);
            const { id } = req.params as { id: string };
            wakeBodySchema.parse(req.body ?? {});
            const mission = missionStore.wakeScheduledMission(account.id, id, 'schedule', Date.now(), runtimeBinding(tokenKind, extras));
            return { ok: true, mission };
        });

        // External HMAC-signed webhook trigger (Tier-A Linux bwrap only; raw body preserved for exact HMAC verification).
        const webhookBuckets = new Map<string, { count: number; until: number }>();
        const MAX_WEBHOOK_BUCKETS = 1024;
        scope.register(async (webhookScope) => {
            webhookScope.addContentTypeParser(
                'application/json',
                { parseAs: 'string', bodyLimit: 64 * 1024 },
                (_req, body, done) => done(null, body),
            );
            webhookScope.addContentTypeParser(
                'text/plain',
                { parseAs: 'string', bodyLimit: 64 * 1024 },
                (_req, body, done) => done(null, body),
            );
            webhookScope.post('/v1/lmc/missions/:id/webhook', { bodyLimit: 64 * 1024 }, async (req) => {
                const { id } = req.params as { id: string };
                if (!MISSION_ID_RE.test(id)) {
                    throw new AccessError(400, 'invalid_mission_id', '任务 ID 格式无效');
                }
                const now = Date.now();
                const rateKey = `${req.ip || 'unknown'}:${id}`;
                if (webhookBuckets.size >= MAX_WEBHOOK_BUCKETS && !webhookBuckets.has(rateKey)) {
                    for (const [k, v] of webhookBuckets) {
                        if (v.until <= now) webhookBuckets.delete(k);
                    }
                    while (webhookBuckets.size >= MAX_WEBHOOK_BUCKETS) {
                        const oldestKey = webhookBuckets.keys().next().value;
                        if (oldestKey === undefined) break;
                        webhookBuckets.delete(oldestKey);
                    }
                }
                const existing = webhookBuckets.get(rateKey);
                const bucket = existing && existing.until > now
                    ? existing
                    : { count: 0, until: now + WEBHOOK_RATE_WINDOW_MS };
                if (bucket.count >= WEBHOOK_MAX_ATTEMPTS_PER_WINDOW) {
                    throw new AccessError(429, 'webhook_rate_limited', 'Webhook 调用过于频繁，请稍后重试');
                }
                bucket.count += 1;
                webhookBuckets.set(rateKey, bucket);

                const rawBody = typeof req.body === 'string'
                    ? req.body
                    : (req.body ? JSON.stringify(req.body) : '');
                const sig = typeof req.headers['x-yulor-webhook-signature'] === 'string'
                    ? req.headers['x-yulor-webhook-signature']
                    : undefined;
                const { mission } = missionStore.triggerWebhook(id, rawBody, sig, now);
                return { ok: true, missionId: mission.id, status: mission.status, autonomyLevel: mission.autonomyLevel };
            });
        });
    });
}
