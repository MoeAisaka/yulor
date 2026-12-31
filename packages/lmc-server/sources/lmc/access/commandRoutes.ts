import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { lmcAuth } from '../auth';
import { accessTransaction } from './transaction';
import { AccessError, canExecuteMachineEngine } from './policy';
import { requireCollaborationAgent, requireSessionAction, sharedActionTarget } from './execution';
import { decryptResourceJson, encryptResourceJson } from './resourceCrypto';
import { allocateSessionSeqBatch, allocateUserSeq } from '@/storage/seq';
import { buildNewMessageUpdate, buildUpdateSessionUpdate, eventRouter } from '@/app/events/eventRouter';
import { randomKeyNaked } from '@/utils/randomKeyNaked';
import { authorizeDeviceRun, requireMachineExecution } from './deviceRuns';
import { notifySharedSession } from './sessionNotifications';
import { assertModelSelectionAllowed, isStoredSessionWorker, resolveEffectiveMemberPolicy } from './memberPolicies';
import { evaluatePromptGuardrails } from './promptGuardrails';
import { recordAccountTraffic } from './userTelemetry';
import { clearActiveBotTurnChannel } from './dingtalk/botTurnAttribution';
import { db } from '@/storage/db';

const ALLOWED_AGENT_MODES_PERMISSIONS = [
    'default',
    'acceptEdits',
    'plan',
    'bypassPermissions',
    'yolo',
    'read-only',
    'safe-yolo',
    'auto',
] as const;

const setAgentModesSchema = z.object({
    permissionMode: z.enum(ALLOWED_AGENT_MODES_PERMISSIONS).nullable().optional(),
    modelMode: z.string().min(1).max(128).nullable().optional(),
    effortLevel: z.string().min(1).max(64).nullable().optional(),
    fastMode: z.boolean().nullable().optional(),
}).strict();

const paramsSchema = z.object({ id: z.string().min(1).max(191) });
const attachmentRefSchema = z.object({
    ref: z.string().min(1).max(512),
    parts: z.array(z.string().min(1).max(512)).max(256).optional(),
    name: z.string().min(1).max(512),
    size: z.number().nonnegative().max(1024 * 1024 * 1024),
    width: z.number().nonnegative().optional(),
    height: z.number().nonnegative().optional(),
    thumbhash: z.string().max(512).optional(),
    assetId: z.string().max(191).optional(),
}).strict();

const SHARED_ACTION_PERMISSION: Record<string, 'read' | 'send' | 'stop' | 'approve' | 'configure'> = {
    abort: 'stop',
    permission: 'approve',
    communication: 'approve',
    'configure-session': 'configure',
    'cancel-session-refresh': 'configure',
    'set-agent-modes': 'configure',
    'goal-action': 'configure',
    readFile: 'read',
    'resource-file': 'read',
    listDirectory: 'read',
    getDirectoryTree: 'read',
    ripgrep: 'read',
    'git-status': 'read',
    'git-diff': 'read',
    'checkpoint-list': 'read',
    'checkpoint-diff': 'read',
    'preview-status': 'read',
    'preview-inspect': 'read',
    'terminal-poll': 'read',
    'review-queue-list': 'read',
    'ui-panel-html': 'read',
    'interactive-panel-get': 'read',
    'worktree-status': 'read',
    'browser-handoff-status': 'read',
    'browser-handoff-frame': 'read',
    'browser-handoff-inspect': 'read',
    'preview-start': 'approve',
    'preview-stop': 'send',
    'preview-element-feedback': 'send',
    'terminal-open': 'approve',
    'terminal-write': 'approve',
    'terminal-resize': 'approve',
    'terminal-handoff-complete': 'approve',
    'terminal-close': 'approve',
    'checkpoint-create': 'send',
    'checkpoint-restore': 'approve',
    'git-revert-file': 'approve',
    'git-revert-hunk': 'approve',
    'git-stage-file': 'approve',
    'git-unstage-file': 'approve',
    'git-stage-hunk': 'approve',
    'git-unstage-hunk': 'approve',
    'git-commit-draft': 'read',
    'git-commit': 'approve',
    'git-pr-preview': 'read',
    'ui-panel-action': 'send',
    'ui-action-submit': 'send',
    'plan-review-decision': 'send',
    'plan-submit-review': 'send',
    'review-queue-resolve': 'send',
    'browser-handoff-start': 'send',
    'browser-handoff-input': 'send',
    'browser-handoff-complete': 'send',
    'browser-handoff-close': 'send',
    dequeue: 'send',
};

const SHARED_ACTION_METHODS = Object.keys(SHARED_ACTION_PERMISSION) as [string, ...string[]];

export function registerCommandRoutes(app: FastifyInstance, deps: { enabled: () => boolean; origin: string }) {
    app.register(async scope => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (!deps.enabled()) return reply.code(404).send({ error: '多账号功能尚未启用' });
            if (req.headers.origin && req.headers.origin !== deps.origin) return reply.code(403).send({ error: '请求来源无效' });
        });
        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) return reply.code(error.status).send({ error: error.message, code: error.code });
            if (error instanceof z.ZodError) return reply.code(400).send({ error: '消息格式无效' });
            return reply.code(500).send({ error: '协作操作未完成，请稍后重试' });
        });
        scope.post('/v1/lmc/sessions/:id/commands', { bodyLimit: 4 * 1024 * 1024 }, async req => {
            const verified = await lmcAuth.verifyToken(req.headers.authorization?.replace(/^Bearer /, '') ?? '');
            if (verified?.kind !== 'web') throw new AccessError(401, 'web_required', '请使用 LMC 网页账号登录');
            const { id: sessionId } = paramsSchema.parse(req.params);
            const input = z.object({ requestId: z.string().min(1).max(128), content: z.string().max(400000) }).strict().parse(req.body);
            const result = await accessTransaction(async tx => {
                const access = await requireSessionAction(tx, verified.userId, sessionId, 'send');
                await authorizeDeviceRun(tx, sessionId);
                let canConfigure = access.session.accountId === verified.userId;
                if (!canConfigure) {
                    try {
                        await requireSessionAction(tx, verified.userId, sessionId, 'configure');
                        canConfigure = true;
                    } catch {
                        canConfigure = false;
                    }
                }
                const { session } = access;
                if (!session.dataEncryptionKey) throw new AccessError(409, 'legacy_key', '此会话尚不支持协作');
                const existing = await tx.lmcSharedCommand.findUnique({ where: { sessionId_actorId_requestId: { sessionId, actorId: verified.userId, requestId: input.requestId } } });
                if (existing) return { id: existing.id, state: existing.state, ownerId: session.accountId, messages: [] };
                await requireCollaborationAgent(session.accountId, sessionId);
                const actorRecord = await tx.account.findUnique({ where: { id: verified.userId }, select: { role: true } });
                const actorRole = actorRecord?.role ?? 'member';
                const actorPolicy = resolveEffectiveMemberPolicy(verified.userId, actorRole);
                let blockedAudit: { category?: string; ruleId?: string; engine?: string | null } | null = null;
                const id = 'lmc-shared:' + randomUUID();
                const deviceRun = await tx.lmcDeviceRun.findUnique({ where: { sessionId }, select: { engine: true } });
                const encryptedRecords = await lmcAuth.withResourceKey(tx, { accountId: session.accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' }, key => {
                    let value: unknown;
                    try { value = decryptResourceJson(key, input.content); } catch { throw new AccessError(400, 'invalid_message', '消息解密失败'); }
                    const rawMeta = decryptResourceJson(key, session.metadata) as Record<string, unknown> | null;
                    const sessionFlavor = deviceRun?.engine ?? (rawMeta && typeof rawMeta.flavor === 'string' ? rawMeta.flavor : null);
                    const prompt = z.object({
                        text: z.string().max(65536).default(''),
                        displayText: z.string().max(2000).optional(),
                        attachments: z.array(attachmentRefSchema).max(20).optional(),
                        meta: z.object({
                            permissionMode: z.string().max(64).optional(),
                            model: z.string().max(128).nullable().optional(),
                            effort: z.string().max(64).nullable().optional(),
                            effortLevel: z.string().max(64).nullable().optional(),
                            fastMode: z.boolean().optional(),
                            intent: z.enum(['queue', 'steer']).optional(),
                        }).strict().optional(),
                    }).strict().parse(value);
                    const attachments = prompt.attachments ?? [];
                    const hasAttachments = attachments.length > 0;
                    if (!prompt.text.trim() && !hasAttachments) {
                        throw new AccessError(400, 'invalid_message', '消息不能为空');
                    }
                    for (const surface of [prompt.text, prompt.displayText ?? '']) {
                        if (!surface.trim()) continue;
                        const guardrail = evaluatePromptGuardrails({
                            text: surface,
                            level: actorPolicy.promptReviewLevel,
                            engine: sessionFlavor,
                            actorRole,
                        });
                        if (guardrail.blocked) {
                            blockedAudit = { category: guardrail.category, ruleId: guardrail.ruleId, engine: sessionFlavor };
                            throw new AccessError(403, 'prompt_policy_blocked', guardrail.message || '提示词触发合规红线拦截');
                        }
                    }
                    if (!canConfigure && /^\s*[!/]/.test(prompt.text)) {
                        throw new AccessError(400, 'command_forbidden', '共享消息请使用普通文字；运行设置由会话拥有者或具备配置权限的协作者管理');
                    }
                    const allowedMeta: Record<string, unknown> = {
                        sentFrom: 'shared',
                        intent: (canConfigure && prompt.meta?.intent === 'steer') ? 'steer' : 'queue',
                        actor: { id: verified.userId, name: access.actorName },
                        sharedCommandId: id,
                        ...(prompt.displayText ? { displayText: prompt.displayText } : {}),
                    };
                    const isWorkerSession = isStoredSessionWorker(rawMeta as Record<string, unknown> | null);
                    const storedModel = rawMeta && typeof rawMeta.modelMode === 'string'
                        ? rawMeta.modelMode
                        : (rawMeta && typeof rawMeta.currentModelCode === 'string' ? rawMeta.currentModelCode : null);
                    const storedEffort = rawMeta && typeof rawMeta.effortLevel === 'string' ? rawMeta.effortLevel : null;
                    if (canConfigure && prompt.meta) {
                        const resolvedEffort = prompt.meta.effort !== undefined ? prompt.meta.effort : prompt.meta.effortLevel;
                        const effectiveModel = prompt.meta.model !== undefined ? prompt.meta.model : storedModel;
                        const effectiveEffort = resolvedEffort !== undefined ? resolvedEffort : storedEffort;
                        const modelOverridden = prompt.meta.model !== undefined && prompt.meta.model !== storedModel;
                        assertModelSelectionAllowed({
                            role: actorRole,
                            policy: actorPolicy,
                            engine: sessionFlavor,
                            modelMode: effectiveModel,
                            effortLevel: effectiveEffort,
                            fastMode: prompt.meta.fastMode ?? null,
                            sessionRole: (isWorkerSession && !modelOverridden) ? 'worker' : 'interactive',
                            isWorkerSession,
                            requireConcreteModelOnWorkerOnly: prompt.meta.model !== undefined,
                        });
                        if (prompt.meta.permissionMode !== undefined) {
                            if ((ALLOWED_AGENT_MODES_PERMISSIONS as readonly string[]).includes(prompt.meta.permissionMode)) {
                                if (
                                    actorRole !== 'admin'
                                    && session.accountId !== verified.userId
                                    && (prompt.meta.permissionMode === 'bypassPermissions' || prompt.meta.permissionMode === 'yolo')
                                ) {
                                    throw new AccessError(403, 'permission_mode_forbidden', '非管理员协作者不能将他人会话切换为免审批权限模式');
                                }
                                allowedMeta.permissionMode = prompt.meta.permissionMode;
                            }
                        }
                        if (prompt.meta.model !== undefined) allowedMeta.model = prompt.meta.model;
                        if (resolvedEffort !== undefined) {
                            allowedMeta.effort = resolvedEffort;
                            allowedMeta.effortLevel = resolvedEffort;
                        }
                        if (prompt.meta.fastMode !== undefined) allowedMeta.fastMode = prompt.meta.fastMode;
                    } else if (session.accountId === verified.userId && !isWorkerSession) {
                        assertModelSelectionAllowed({
                            role: actorRole,
                            policy: actorPolicy,
                            engine: sessionFlavor,
                            modelMode: storedModel,
                            effortLevel: storedEffort,
                            fastMode: null,
                            sessionRole: 'interactive',
                            requireConcreteModelOnWorkerOnly: false,
                        });
                    }
                    const records: Array<{ localId: string; ciphertext: string }> = [];
                    for (const att of attachments) {
                        const fileLocalId = `${id}:file:${randomUUID()}`;
                        const fileCipher = encryptResourceJson(key, {
                            role: 'session',
                            content: {
                                type: 'session',
                                data: {
                                    id: randomUUID(),
                                    time: Date.now(),
                                    role: 'user',
                                    ev: {
                                        t: 'file',
                                        ref: att.ref,
                                        name: att.name,
                                        size: att.size,
                                        ...(att.parts ? { parts: att.parts } : {}),
                                        ...(att.width && att.height && att.width > 0 && att.height > 0
                                            ? { image: { width: att.width, height: att.height, ...(att.thumbhash ? { thumbhash: att.thumbhash } : {}) } }
                                            : {}),
                                    },
                                },
                            },
                        });
                        records.push({ localId: fileLocalId, ciphertext: fileCipher });
                    }
                    const userCipher = encryptResourceJson(key, {
                        role: 'user',
                        localKey: id,
                        content: { type: 'text', text: prompt.text },
                        meta: allowedMeta,
                    });
                    records.push({ localId: id, ciphertext: userCipher });
                    return records;
                });
                const seqs = await allocateSessionSeqBatch(sessionId, encryptedRecords.length, tx);
                const createdMessages = [];
                for (let i = 0; i < encryptedRecords.length; i++) {
                    const rec = encryptedRecords[i];
                    const msg = await tx.sessionMessage.create({
                        data: { sessionId, localId: rec.localId, seq: seqs[i], content: { t: 'encrypted', c: rec.ciphertext } },
                    });
                    createdMessages.push(msg);
                }
                await tx.lmcSharedCommand.create({ data: { id, sessionId, actorId: verified.userId, requestId: input.requestId, policyVersion: access.version } });
                await tx.lmcAccessAudit.create({ data: { actorId: verified.userId, kind: 'session', targetId: sessionId, action: 'command.queue', after: { commandId: id } } });
                return { id, state: 'queued', ownerId: session.accountId, messages: createdMessages };
            }).catch(async (err) => {
                if (err instanceof AccessError && err.code === 'prompt_policy_blocked') {
                    await db.lmcAccessAudit.create({
                        data: {
                            actorId: verified.userId,
                            kind: 'session',
                            targetId: sessionId,
                            action: 'prompt.blocked',
                            after: { code: err.code },
                        },
                    }).catch(() => {});
                }
                throw err;
            });
            recordAccountTraffic({ accountId: verified.userId, rxBytes: input.content.length, countRequest: true });
            // A collaborator's web turn is never a robot turn, even on a session a robot also answers.
            clearActiveBotTurnChannel(sessionId);
            if (result.messages && result.messages.length > 0) {
                for (const msg of result.messages) {
                    eventRouter.emitUpdate({
                        userId: result.ownerId,
                        payload: buildNewMessageUpdate(msg, sessionId, await allocateUserSeq(result.ownerId), randomKeyNaked(12)),
                        recipientFilter: { type: 'all-interested-in-session', sessionId },
                    });
                }
            }
            return { commandId: result.id, state: result.state };
        });
        // Recovery only returns unclaimed commands. The execution boundary
        // still rechecks the sender's current permission before claiming one.
        scope.get('/v1/lmc/sessions/:id/commands/pending', async req => {
            const verified = await lmcAuth.verifyToken(req.headers.authorization?.replace(/^Bearer /, '') ?? '');
            if (!verified || verified.kind === 'web') throw new AccessError(401, 'agent_required', '需要会话 Agent');
            const { id: sessionId } = paramsSchema.parse(req.params);
            const session = await db.session.findUnique({ where: { id: sessionId }, select: { accountId: true } });
            if (session?.accountId !== verified.userId || (verified.kind === 'session' && verified.extras?.sessionId !== sessionId)) throw new AccessError(403, 'agent_required', '会话 Agent 不匹配');
            const commands = await db.lmcSharedCommand.findMany({ where: { sessionId, state: 'queued' }, select: { id: true } });
            const messages = await db.sessionMessage.findMany({ where: { sessionId, localId: { in: commands.map(c => c.id) } }, orderBy: { seq: 'asc' }, select: { content: true } });
            return { messages };
        });
        scope.post('/v1/lmc/sessions/:id/commands/claim', { bodyLimit: 2048 }, async req => {
            const verified = await lmcAuth.verifyToken(req.headers.authorization?.replace(/^Bearer /, '') ?? '');
            if (!verified || verified.kind === 'web') throw new AccessError(401, 'agent_required', '需要会话 Agent');
            const { id: sessionId } = paramsSchema.parse(req.params);
            const { commandId } = z.object({ commandId: z.string().min(1).max(191) }).strict().parse(req.body);
            return accessTransaction(async tx => {
                const session = await tx.session.findUnique({ where: { id: sessionId }, select: { accountId: true } });
                if (session?.accountId !== verified.userId || (verified.kind === 'session' && verified.extras?.sessionId !== sessionId)) throw new AccessError(403, 'agent_required', '会话 Agent 不匹配');
                const command = await tx.lmcSharedCommand.findUnique({ where: { id: commandId } });
                if (!command || command.sessionId !== sessionId || command.state !== 'queued') return { allowed: false };
                let allowed = false;
                try { const access = await requireSessionAction(tx, command.actorId, sessionId, 'send'); await authorizeDeviceRun(tx, sessionId); allowed = command.policyVersion === access.version; } catch (error) { if (!(error instanceof AccessError)) throw error; }
                await tx.lmcSharedCommand.update({ where: { id: commandId }, data: { state: allowed ? 'started' : 'cancelled', claimedAt: new Date() } });
                await tx.lmcAccessAudit.create({ data: { actorId: command.actorId, kind: 'session', targetId: sessionId, action: allowed ? 'command.start' : 'command.cancel', after: { commandId } } });
                return { allowed };
            });
        });
        scope.post('/v1/lmc/sessions/:id/action', { bodyLimit: 4 * 1024 * 1024 }, async req => {
            const verified = await lmcAuth.verifyToken(req.headers.authorization?.replace(/^Bearer /, '') ?? '');
            if (verified?.kind !== 'web') throw new AccessError(401, 'web_required', '请使用 LMC 网页账号登录');
            const { id: sessionId } = paramsSchema.parse(req.params);
            const input = z.object({ method: z.enum(SHARED_ACTION_METHODS), params: z.string().max(400000) }).strict().parse(req.body);
            const requiredAction = SHARED_ACTION_PERMISSION[input.method];
            recordAccountTraffic({ accountId: verified.userId, rxBytes: input.params.length, countRequest: input.method !== 'browser-handoff-frame' && input.method !== 'terminal-poll' });

            // Dedicated authoritative DB-backed path for set-agent-modes:
            // Works whether the member's session is online or resting, broadcasts
            // metadata updates to owner + CLI + collaborators so picks never snap back,
            // enforces strict schema validation (P2-5), fail-closed CLI grants (P2-4),
            // and per-user model/effort/fastMode policies.
            if (input.method === 'set-agent-modes') {
                const updated = await accessTransaction(async tx => {
                    const current = await requireSessionAction(tx, verified.userId, sessionId, requiredAction, input.method);
                    await authorizeDeviceRun(tx, sessionId);
                    if (!current.session.dataEncryptionKey) throw new AccessError(409, 'legacy_key', '旧会话不支持协作');
                    const actorRecord = await tx.account.findUnique({ where: { id: verified.userId }, select: { role: true } });
                    const actorRole = actorRecord?.role ?? 'member';
                    const actorPolicy = resolveEffectiveMemberPolicy(verified.userId, actorRole);

                    return lmcAuth.withResourceKey(tx, { accountId: current.session.accountId, ownerKey: current.session.dataEncryptionKey, keyMode: 'sealed' }, async key => {
                        const raw = decryptResourceJson(key, input.params);
                        const patch = setAgentModesSchema.parse(raw);
                        const rawMeta = decryptResourceJson(key, current.session.metadata);
                        const metaObj = (rawMeta && typeof rawMeta === 'object' && !Array.isArray(rawMeta))
                            ? { ...(rawMeta as Record<string, unknown>) }
                            : {};
                        const sessionMachineId = typeof metaObj.machineId === 'string' && metaObj.machineId.trim() ? metaObj.machineId.trim() : null;
                        const sessionFlavor = typeof metaObj.flavor === 'string' && metaObj.flavor.trim() ? metaObj.flavor.trim() : null;

                        if (current.session.accountId !== verified.userId && actorRole !== 'admin') {
                            if (!sessionMachineId || !sessionFlavor || (sessionFlavor !== 'agy' && sessionFlavor !== 'codex' && sessionFlavor !== 'claude')) {
                                throw new AccessError(403, 'engine_forbidden', '无法验证此会话的设备或引擎授权，已拒绝修改配置');
                            }
                            const [machineRecord, machinePolicy] = await Promise.all([
                                tx.machine.findUnique({ where: { id: sessionMachineId }, select: { accountId: true } }),
                                tx.lmcResourcePolicy.findUnique({
                                    where: { kind_resourceId: { kind: 'machine', resourceId: sessionMachineId } },
                                    include: { grants: { where: { accountId: verified.userId } } },
                                }),
                            ]);
                            const isMachineOwner = Boolean(machineRecord && machineRecord.accountId === verified.userId);
                            if (!isMachineOwner) {
                                const machineActions = Array.isArray(machinePolicy?.grants[0]?.actions)
                                    ? (machinePolicy.grants[0].actions as string[])
                                    : null;
                                if (!machineActions || !canExecuteMachineEngine(machineActions, sessionFlavor)) {
                                    throw new AccessError(403, 'engine_forbidden', '你没有在此设备上使用该 CLI 引擎模型配置的权限');
                                }
                            }
                            if (patch.permissionMode === 'bypassPermissions' || patch.permissionMode === 'yolo') {
                                throw new AccessError(403, 'permission_mode_forbidden', '非管理员协作者不能将他人会话切换为免审批权限模式');
                            }
                        }

                        const storedModel = typeof metaObj.modelMode === 'string'
                            ? metaObj.modelMode
                            : (typeof metaObj.currentModelCode === 'string' ? metaObj.currentModelCode : null);
                        const storedEffort = typeof metaObj.effortLevel === 'string' ? metaObj.effortLevel : null;
                        const effectiveModel = patch.modelMode !== undefined ? patch.modelMode : storedModel;
                        const effectiveEffort = patch.effortLevel !== undefined ? patch.effortLevel : storedEffort;
                        const isWorkerSession = isStoredSessionWorker(metaObj);
                        const modelChanged = patch.modelMode !== undefined && patch.modelMode !== storedModel;
                        assertModelSelectionAllowed({
                            role: actorRole,
                            policy: actorPolicy,
                            engine: sessionFlavor,
                            modelMode: effectiveModel,
                            effortLevel: effectiveEffort,
                            fastMode: patch.fastMode ?? null,
                            sessionRole: (isWorkerSession && !modelChanged) ? 'worker' : 'interactive',
                            requireConcreteModelOnWorkerOnly: !isWorkerSession || patch.modelMode !== undefined,
                        });

                        const nextMeta: Record<string, unknown> = {
                            ...metaObj,
                            ...(patch.permissionMode !== undefined ? { permissionMode: patch.permissionMode, permissionModeSource: 'explicit' } : {}),
                            ...(patch.modelMode !== undefined ? { modelMode: patch.modelMode } : {}),
                            ...(patch.effortLevel !== undefined ? { effortLevel: patch.effortLevel } : {}),
                            ...(patch.fastMode !== undefined ? { fastMode: patch.fastMode } : {}),
                        };
                        const encryptedMeta = encryptResourceJson(key, nextMeta);
                        const nextVersion = current.session.metadataVersion + 1;
                        const cas = await tx.session.updateMany({
                            where: { id: sessionId, metadataVersion: current.session.metadataVersion },
                            data: {
                                metadata: encryptedMeta,
                                metadataVersion: nextVersion,
                            },
                        });
                        if (cas.count === 0) {
                            throw new AccessError(409, 'sharing_conflict', '会话配置刚被并发更新，请重试');
                        }
                        await tx.lmcAccessAudit.create({
                            data: {
                                actorId: verified.userId,
                                kind: 'session',
                                targetId: sessionId,
                                action: 'session.set-agent-modes',
                                after: patch,
                            },
                        });
                        return {
                            ownerId: current.session.accountId,
                            encryptedMeta,
                            nextVersion,
                            encryptedResult: encryptResourceJson(key, {
                                ok: true,
                                metadata: nextMeta,
                                metadataVersion: nextVersion,
                            }),
                        };
                    });
                });

                const updSeq = await allocateUserSeq(updated.ownerId);
                eventRouter.emitUpdate({
                    userId: updated.ownerId,
                    payload: buildUpdateSessionUpdate(
                        sessionId,
                        updSeq,
                        randomKeyNaked(12),
                        { value: updated.encryptedMeta, version: updated.nextVersion },
                    ),
                    recipientFilter: { type: 'all-interested-in-session', sessionId },
                });
                void notifySharedSession(updated.ownerId, sessionId);
                return { result: updated.encryptedResult };
            }

            // Resolve the live target first. Authorization is checked again in
            // the transaction immediately before emitting the operation.
            const access = await accessTransaction(tx => requireSessionAction(tx, verified.userId, sessionId, requiredAction, input.method));
            const target = await sharedActionTarget(access.session.accountId, sessionId, input.method);
            let delivery: Promise<unknown> | undefined;
            await accessTransaction(async tx => {
                const current = await requireSessionAction(tx, verified.userId, sessionId, requiredAction, input.method);
                await authorizeDeviceRun(tx, sessionId);
                if (!current.session.dataEncryptionKey) throw new AccessError(409, 'legacy_key', '旧会话不支持协作');
                let isResourceChunkContinuation = false;
                const params = await lmcAuth.withResourceKey(tx, { accountId: current.session.accountId, ownerKey: current.session.dataEncryptionKey, keyMode: 'sealed' }, async key => {
                    const raw = decryptResourceJson(key, input.params);
                    let value: unknown;
                    if (input.method === 'abort') {
                        value = z.object({ reason: z.string().max(4000).optional() }).strict().parse(raw);
                    } else if (input.method === 'permission') {
                        value = z.object({ id: z.string().min(1).max(200), approved: z.boolean(), decision: z.enum(['approved', 'approved_for_session', 'denied', 'abort']).optional(), mode: z.string().max(64).optional(), allowTools: z.array(z.string().max(128)).max(100).optional(), updatedInput: z.record(z.string(), z.unknown()).optional() }).strict().parse(raw);
                        if (current.session.tag?.startsWith('specialist:')) {
                            const decision = value as { id: string; approved: boolean };
                            value = { id: decision.id, approved: decision.approved, decision: decision.approved ? 'approved' : 'denied' };
                        }
                    } else if (input.method === 'communication') {
                        value = z.object({ id: z.string().min(1).max(200), kind: z.string().max(64), status: z.enum(['answered', 'cancelled']), answers: z.record(z.string(), z.unknown()).optional() }).strict().parse(raw);
                    } else if (input.method === 'resource-file') {
                        const parsed = z.object({
                            path: z.string().min(1).max(4096),
                            action: z.enum(['download', 'open-host']),
                            offset: z.number().int().nonnegative().optional(),
                            revision: z.string().max(128).optional(),
                        }).strict().parse(raw);
                        if (parsed.action === 'open-host') {
                            await requireSessionAction(tx, verified.userId, sessionId, 'send');
                        }
                        if (typeof parsed.offset === 'number' && parsed.offset > 0 && typeof parsed.revision === 'string' && parsed.revision.trim().length > 0) {
                            isResourceChunkContinuation = true;
                        }
                        // Stamp authoritative server-side shared-access flag so the Agent confines reads/open-host to the session root.
                        const isSessionOwner = current.session.accountId === verified.userId;
                        value = { ...parsed, __lmcSharedScope: true, ...(isSessionOwner ? { __lmcCallerIsOwner: true } : {}) };
                    } else {
                        const obj = raw && typeof raw === 'object' && !Array.isArray(raw)
                            ? { ...(raw as Record<string, unknown>) }
                            : {};
                        delete obj.__lmcSharedScope;
                        delete obj.__lmcCallerIsOwner;
                        if (
                            input.method === 'readFile'
                            || input.method === 'listDirectory'
                            || input.method === 'getDirectoryTree'
                            || input.method === 'ripgrep'
                        ) {
                            obj.__lmcSharedScope = true;
                            if (current.session.accountId === verified.userId) {
                                obj.__lmcCallerIsOwner = true;
                            }
                        }
                        value = obj;
                        if (input.method === 'configure-session') {
                            const rec = value as Record<string, unknown>;
                            const targetEngine = typeof rec.engine === 'string'
                                ? rec.engine.trim()
                                : (typeof rec.switchEngine === 'string' ? rec.switchEngine.trim() : '');
                            if (targetEngine) {
                                // Enforce per-CLI authorization on cross-engine switch / handoff requests.
                                const rawMeta = decryptResourceJson(key, current.session.metadata) as Record<string, unknown> | null;
                                const sessionMachineId = rawMeta && typeof rawMeta.machineId === 'string' ? rawMeta.machineId : null;
                                if (current.session.accountId !== verified.userId) {
                                    throw new AccessError(403, 'engine_forbidden', '共享协作会话暂不支持切换其他 CLI 引擎');
                                }
                                if (sessionMachineId) {
                                    await requireMachineExecution(tx, verified.userId, sessionMachineId, targetEngine);
                                }
                            }
                        }
                    }
                    return encryptResourceJson(key, value);
                });
                // Avoid spamming audit table with high-frequency polling/interactive frames or keystrokes.
                const skipAudit = input.method === 'browser-handoff-frame'
                    || input.method === 'browser-handoff-input'
                    || input.method === 'browser-handoff-inspect'
                    || input.method === 'terminal-poll'
                    || input.method === 'terminal-write'
                    || input.method === 'preview-inspect'
                    || isResourceChunkContinuation;
                if (!skipAudit) {
                    await tx.lmcAccessAudit.create({ data: { actorId: verified.userId, kind: 'session', targetId: sessionId, action: 'session.' + input.method } });
                }
                const rpcTimeoutMs = input.method === 'git-commit' || input.method === 'git-push' || input.method === 'git-pr-create'
                    ? 125_000
                    : 30_000;
                delivery = target.timeout(rpcTimeoutMs).emitWithAck('rpc-request', { method: `${sessionId}:${input.method}`, params });
                // Register a rejection handler now; the transaction commits
                // before waiting for the Agent's response.
                void delivery.catch(() => {});
            });
            try { return { result: await delivery }; }
            catch { throw new AccessError(504, 'action_unconfirmed', '操作结果尚未确认，请查看会话状态后再试'); }
        });
    });
}
