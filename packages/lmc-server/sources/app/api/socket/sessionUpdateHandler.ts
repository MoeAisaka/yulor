import { getMetricsLabelsFromSocket, sessionAliveEventsCounter, websocketEventsCounter } from "@/app/monitoring/metrics2";
import { activityCache } from "@/app/presence/sessionCache";
import { buildNewMessageUpdate, buildSessionActivityEphemeral, buildUpdateSessionUpdate, ClientConnection, eventRouter } from "@/app/events/eventRouter";
import { db } from "@/storage/db";
import { allocateSessionSeq, allocateUserSeq } from "@/storage/seq";
import { AsyncLock } from "@/utils/lock";
import { log } from "@/utils/log";
import { randomKeyNaked } from "@/utils/randomKeyNaked";
import { Socket } from "socket.io";
import { lmcAuth } from "@/lmc/auth";
import { multiAccountEnabled } from "@/lmc/access/features";
import { notifySharedSession } from "@/lmc/access/sessionNotifications";
import { decryptResourceJson, encryptResourceJson } from "@/lmc/access/resourceCrypto";
import { type AccountRole } from "@/lmc/access/policy";
import {
    assertModelSelectionAllowed,
    hasEngineSpecificModelRestrictions,
    hasModelPolicyRestrictions,
    isStoredSessionWorker,
    resolveEffectiveMemberPolicy,
    type EffectiveMemberPolicy,
} from "@/lmc/access/memberPolicies";
import { resolveSharedRuntimeLaunchModes } from "@/lmc/access/launchModes";
import { botScopeFromSessionMetadata, confidentialScopeFromSessionMetadata, quickAskScopeFromSessionMetadata } from "@/lmc/access/runtimeScope";
import { notifySessionAgentStateUpdated } from "@/lmc/access/dingtalk/approvalCards";
import { clearActiveBotTurnChannel } from "@/lmc/access/dingtalk/botTurnAttribution";

function extractSharedLaunchRecord(meta: Record<string, unknown> | null): Record<string, unknown> {
    const raw = meta?.sharedLaunch;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
    return raw as Record<string, unknown>;
}

function extractSharedLaunchString(meta: Record<string, unknown> | null, key: 'modelMode' | 'effortLevel'): string | null {
    const raw = extractSharedLaunchRecord(meta);
    const val = raw[key];
    return typeof val === 'string' && val.trim() ? val.trim() : null;
}

function extractSharedLaunchBoolean(meta: Record<string, unknown> | null, key: 'fastMode'): boolean | null {
    const raw = extractSharedLaunchRecord(meta);
    const val = raw[key];
    return typeof val === 'boolean' ? val : null;
}

function extractCurrentModelCode(meta: Record<string, unknown> | null): string | null {
    if (!meta) return null;
    return typeof meta.currentModelCode === 'string' && meta.currentModelCode.trim()
        ? meta.currentModelCode.trim()
        : null;
}

/**
 * Authoritative anti-tampering check enforced for ALL roles (including `admin`) and ALL
 * connection types (including `session-scoped` runtime tokens): once a session carries a
 * server-stamped `dingtalkBot` marker, client/agent `update-metadata` writes may NEVER
 * remove, downgrade, or retarget it (otherwise a group-chat session could strip
 * `botMode: 'group'` and escape group-chat privacy isolation on the next claim/rebalance).
 */
export function assertBotScopeNotMutated(input: {
    storedMeta: Record<string, unknown> | null;
    nextMeta: Record<string, unknown>;
}): void {
    const storedConfidential = confidentialScopeFromSessionMetadata(input.storedMeta);
    const nextConfidential = confidentialScopeFromSessionMetadata(input.nextMeta);
    if (storedConfidential && !nextConfidential) {
        throw new AccessError(
            403,
            'confidential_scope_immutable',
            '机密专属会话隔离标记不可通过元数据更新移除或修改',
        );
    }
    if (!storedConfidential && nextConfidential) {
        throw new AccessError(
            403,
            'confidential_scope_immutable',
            '普通会话不可通过元数据更新事后伪造机密隔离标记',
        );
    }
    const storedQuickAsk = quickAskScopeFromSessionMetadata(input.storedMeta);
    if (storedQuickAsk && !quickAskScopeFromSessionMetadata(input.nextMeta)) {
        throw new AccessError(
            403,
            'bot_scope_immutable',
            '快问会话隔离标记不可通过元数据更新移除或修改',
        );
    }
    const storedScope = botScopeFromSessionMetadata(input.storedMeta);
    if (!storedScope) return;
    const nextScope = botScopeFromSessionMetadata(input.nextMeta);
    const storedMarker = input.storedMeta?.dingtalkBot;
    const nextMarker = input.nextMeta.dingtalkBot;
    const storedConv = storedMarker && typeof storedMarker === 'object' && !Array.isArray(storedMarker)
        && typeof (storedMarker as Record<string, unknown>).conversationId === 'string'
        ? (storedMarker as Record<string, unknown>).conversationId
        : null;
    const nextConv = nextMarker && typeof nextMarker === 'object' && !Array.isArray(nextMarker)
        && typeof (nextMarker as Record<string, unknown>).conversationId === 'string'
        ? (nextMarker as Record<string, unknown>).conversationId
        : null;
    if (!nextScope || nextScope.botMode !== storedScope.botMode || (storedConv !== null && nextConv !== storedConv)) {
        throw new AccessError(
            403,
            'bot_scope_immutable',
            '机器人会话隔离标记不可通过元数据更新移除或修改',
        );
    }
}

/**
 * Authoritative anti-forgery check enforced for ALL non-admin metadata writes
 * (including `session-scoped` runtime tokens): never allow promoting a non-worker
 * session into `orchestration.role = 'worker'` via client metadata writes.
 */
export function assertOrchestrationRoleNotForged(input: {
    actorRole: AccountRole;
    storedMeta: Record<string, unknown> | null;
    nextMeta: Record<string, unknown>;
}): void {
    if (input.actorRole === 'admin') return;
    if (!isStoredSessionWorker(input.storedMeta) && isStoredSessionWorker(input.nextMeta)) {
        throw new AccessError(
            403,
            'orchestration_role_forbidden',
            '仅中枢执行单元调度可将普通会话标记为执行节点',
        );
    }
}

/**
 * Authoritative policy validation for direct `user-scoped` and `web`-token `update-metadata` writes.
 * Uses the exact same `resolveSharedRuntimeLaunchModes` semantics as runtime claim/dispatch so
 * client writes cannot hide behind `currentModelCode` or explicit `modelMode: null` fallbacks,
 * while still allowing unrelated edits (rename/archive) and downward self-healing clamps after
 * live admin policy tightening.
 */
export function validateUserScopedSessionMetadataUpdate(input: {
    actorRole: AccountRole;
    policy: EffectiveMemberPolicy;
    trustedFlavor: string | null;
    storedMeta: Record<string, unknown> | null;
    nextMeta: Record<string, unknown>;
}): void {
    const { actorRole, policy, trustedFlavor, storedMeta, nextMeta } = input;
    assertBotScopeNotMutated({ storedMeta, nextMeta });
    if (actorRole === 'admin') return;

    assertOrchestrationRoleNotForged({ actorRole, storedMeta, nextMeta });
    const storedIsWorker = isStoredSessionWorker(storedMeta);

    const storedResolved = resolveSharedRuntimeLaunchModes(storedMeta, extractSharedLaunchRecord(storedMeta));
    const nextResolved = resolveSharedRuntimeLaunchModes(nextMeta, extractSharedLaunchRecord(nextMeta));
    const storedEffectiveModel = storedResolved.modelMode ?? null;
    const nextEffectiveModel = nextResolved.modelMode ?? null;
    const storedEffectiveEffort = storedResolved.effortLevel ?? null;
    const nextEffectiveEffort = nextResolved.effortLevel ?? null;
    const storedEffectiveFast = storedResolved.fastMode;
    const nextEffectiveFast = nextResolved.fastMode;

    const storedLaunchModel = extractSharedLaunchString(storedMeta, 'modelMode');
    const nextLaunchModel = extractSharedLaunchString(nextMeta, 'modelMode');
    const storedLaunchEffort = extractSharedLaunchString(storedMeta, 'effortLevel');
    const nextLaunchEffort = extractSharedLaunchString(nextMeta, 'effortLevel');
    const storedLaunchFast = extractSharedLaunchBoolean(storedMeta, 'fastMode');
    const nextLaunchFast = extractSharedLaunchBoolean(nextMeta, 'fastMode');

    const storedCurrentCode = extractCurrentModelCode(storedMeta);
    const nextCurrentCode = extractCurrentModelCode(nextMeta);

    const effectiveModelChanged = nextEffectiveModel !== storedEffectiveModel;
    const effectiveEffortChanged = nextEffectiveEffort !== storedEffectiveEffort;
    const effectiveFastChanged = nextEffectiveFast !== storedEffectiveFast;
    const launchModelChanged = nextLaunchModel !== storedLaunchModel;
    const launchEffortChanged = nextLaunchEffort !== storedLaunchEffort;
    const launchFastChanged = nextLaunchFast !== storedLaunchFast;
    const currentCodeChanged = nextCurrentCode !== storedCurrentCode;
    const hasEngineRules = hasEngineSpecificModelRestrictions(policy);

    const anyPolicyFieldChanged = effectiveModelChanged
        || effectiveEffortChanged
        || effectiveFastChanged
        || launchModelChanged
        || launchEffortChanged
        || launchFastChanged
        || currentCodeChanged;

    if (!anyPolicyFieldChanged) {
        return;
    }

    // Validate the resolved runtime-effective model/effort/fastMode whenever any effective
    // policy field changes (except a pure downward fastMode=false toggle when model & effort are untouched).
    const isPureFastDisable = effectiveFastChanged
        && !nextEffectiveFast
        && !effectiveModelChanged
        && !effectiveEffortChanged
        && !launchModelChanged
        && !launchEffortChanged
        && nextLaunchFast !== true
        && !currentCodeChanged;

    if (!isPureFastDisable && (effectiveModelChanged || effectiveEffortChanged || effectiveFastChanged)) {
        if ((nextEffectiveModel || nextEffectiveEffort || (!storedIsWorker && policy.modelPolicy.workerOnlyEngines.length > 0)) && hasEngineRules && !trustedFlavor) {
            throw new AccessError(403, 'model_forbidden', '当前会话引擎信息缺失，无法校验账号模型权限');
        }
        assertModelSelectionAllowed({
            role: actorRole,
            policy,
            engine: trustedFlavor,
            modelMode: nextEffectiveModel,
            effortLevel: nextEffectiveEffort,
            fastMode: nextEffectiveFast ? true : null,
            sessionRole: (storedIsWorker && !effectiveModelChanged) ? 'worker' : 'interactive',
            isWorkerSession: storedIsWorker,
            requireConcreteModelOnWorkerOnly: !storedIsWorker || effectiveModelChanged,
        });
    }

    // `currentModelCode` is validated strictly as an additional check when changed, never as a
    // substitute for the launch-effective `modelMode`.
    if (currentCodeChanged && nextCurrentCode !== null) {
        if (hasEngineRules && !trustedFlavor) {
            throw new AccessError(403, 'model_forbidden', '当前会话引擎信息缺失，无法校验账号模型权限');
        }
        assertModelSelectionAllowed({
            role: actorRole,
            policy,
            engine: trustedFlavor,
            modelMode: nextCurrentCode,
            effortLevel: nextEffectiveEffort,
            fastMode: nextEffectiveFast ? true : null,
            sessionRole: 'interactive',
            isWorkerSession: storedIsWorker,
            requireConcreteModelOnWorkerOnly: true,
        });
    }

    if (launchModelChanged || launchEffortChanged || launchFastChanged) {
        const isPureLaunchClear = nextLaunchModel === null && nextLaunchEffort === null && nextLaunchFast !== true;
        if (!isPureLaunchClear) {
            if (hasEngineRules && !trustedFlavor) {
                throw new AccessError(403, 'model_forbidden', '当前会话引擎信息缺失，无法校验账号模型权限');
            }
            assertModelSelectionAllowed({
                role: actorRole,
                policy,
                engine: trustedFlavor,
                modelMode: nextLaunchModel,
                effortLevel: nextLaunchEffort,
                fastMode: nextLaunchFast === true ? true : null,
                sessionRole: (storedIsWorker && !launchModelChanged) ? 'worker' : 'interactive',
                isWorkerSession: storedIsWorker,
                requireConcreteModelOnWorkerOnly: !storedIsWorker || launchModelChanged,
            });
        }
    }
}
/**
 * Single authoritative entry point invoked by the `update-metadata` socket handler for
 * every connection type and every account role (including `admin`).
 */
export function validateSessionMetadataUpdateForConnection(input: {
    actorRole: AccountRole;
    isWebOrUserScoped: boolean;
    policy: EffectiveMemberPolicy | null;
    trustedFlavor: string | null;
    storedMeta: Record<string, unknown> | null;
    nextMeta: Record<string, unknown>;
}): void {
    assertBotScopeNotMutated({ storedMeta: input.storedMeta, nextMeta: input.nextMeta });
    if (input.actorRole === 'admin') {
        return;
    }
    if (input.isWebOrUserScoped) {
        validateUserScopedSessionMetadataUpdate({
            actorRole: input.actorRole,
            policy: input.policy!,
            trustedFlavor: input.trustedFlavor,
            storedMeta: input.storedMeta,
            nextMeta: input.nextMeta,
        });
    } else {
        assertOrchestrationRoleNotForged({
            actorRole: input.actorRole,
            storedMeta: input.storedMeta,
            nextMeta: input.nextMeta,
        });
    }
}

import { enforceEncryptedUserMessageGovernance } from "@/lmc/access/messageGovernance";
import { AccessError } from "@/lmc/access/policy";
import { clearSessionTelemetrySample, recordAccountTraffic, recordSessionActivitySample, recordSessionMemorySample } from "@/lmc/access/userTelemetry";

export function sessionUpdateHandler(userId: string, socket: Socket, connection: ClientConnection) {
    const labels = getMetricsLabelsFromSocket(socket);
    socket.on('update-metadata', async (data: any, callback: (response: any) => void) => {
        try {
            const { sid, metadata, expectedVersion } = data;

            // Validate input
            if (!sid || typeof metadata !== 'string' || typeof expectedVersion !== 'number') {
                if (callback) {
                    callback({ result: 'error' });
                }
                return;
            }

            // Resolve session
            const session = await db.session.findUnique({
                where: { id: sid, accountId: userId }
            });
            if (!session) {
                callback?.({ result: 'error' });
                return;
            }

            // Check version
            if (session.metadataVersion !== expectedVersion) {
                callback({ result: 'version-mismatch', version: session.metadataVersion, metadata: session.metadata });
                return null;
            }

            // Enforce dingtalkBot immutability across ALL roles & connection types (including admin
            // and session-scoped runners), per-user model/effort/fastMode policy on direct
            // user-scoped AND web-token writes (fail-closed), and orchestration.role anti-forgery
            // across all non-admin connection types.
            if (multiAccountEnabled()) {
                const isWebOrUserScoped = connection.connectionType === 'user-scoped'
                    || socket.data?.authKind === 'web';
                const actorRecord = await db.account.findUnique({ where: { id: userId }, select: { role: true } });
                const actorRole = (actorRecord?.role as AccountRole) ?? 'member';
                const isAdmin = actorRole === 'admin';
                const policy = isAdmin ? null : resolveEffectiveMemberPolicy(userId, actorRole);
                const hasRestrictions = policy ? hasModelPolicyRestrictions(policy) : false;
                if (!isAdmin && isWebOrUserScoped && hasRestrictions && !session.dataEncryptionKey) {
                    callback?.({ result: 'error', code: 'policy_unverifiable', error: '此旧会话使用账号级密钥，无法校验账号模型权限' });
                    return;
                }
                if (session.dataEncryptionKey) {
                    const deviceRun = (!isAdmin && isWebOrUserScoped)
                        ? await db.lmcDeviceRun.findUnique({
                            where: { sessionId: sid },
                            select: { engine: true },
                        })
                        : null;
                    try {
                        await db.$transaction(tx => lmcAuth.withResourceKey(
                            tx,
                            { accountId: userId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                            key => {
                                let storedMeta: Record<string, unknown> | null = null;
                                try {
                                    const parsedStored = decryptResourceJson(key, session.metadata);
                                    if (parsedStored && typeof parsedStored === 'object' && !Array.isArray(parsedStored)) {
                                        storedMeta = parsedStored as Record<string, unknown>;
                                    }
                                } catch {
                                    storedMeta = null;
                                }
                                let nextMeta: Record<string, unknown>;
                                try {
                                    const parsedNext = decryptResourceJson(key, metadata);
                                    if (!parsedNext || typeof parsedNext !== 'object' || Array.isArray(parsedNext)) {
                                        throw new AccessError(400, 'invalid_message', '会话元数据格式无效');
                                    }
                                    nextMeta = parsedNext as Record<string, unknown>;
                                } catch (e) {
                                    if (e instanceof AccessError) throw e;
                                    throw new AccessError(400, 'invalid_message', '会话元数据解密失败，无法校验会话安全策略');
                                }
                                // Resolve authoritative engine from deviceRun or stored session metadata (never trust client-changed flavor).
                                let trustedFlavor: string | null = deviceRun?.engine ?? null;
                                if (!trustedFlavor && storedMeta && typeof storedMeta.flavor === 'string') {
                                    trustedFlavor = storedMeta.flavor;
                                }
                                validateSessionMetadataUpdateForConnection({
                                    actorRole,
                                    isWebOrUserScoped,
                                    policy,
                                    trustedFlavor,
                                    storedMeta,
                                    nextMeta,
                                });
                            },
                        ));
                    } catch (err) {
                        if (err instanceof AccessError) {
                            callback?.({ result: 'error', code: err.code, error: err.message });
                            return;
                        }
                        callback?.({ result: 'error', code: 'policy_unverifiable', error: '无法校验账号模型权限' });
                        return;
                    }
                }
            }

            // Update metadata
            const { count } = await db.session.updateMany({
                where: { id: sid, metadataVersion: expectedVersion },
                data: {
                    metadata: metadata,
                    metadataVersion: expectedVersion + 1
                }
            });
            if (count === 0) {
                callback({ result: 'version-mismatch', version: session.metadataVersion, metadata: session.metadata });
                return null;
            }

            // Generate session metadata update
            const updSeq = await allocateUserSeq(userId);
            const metadataUpdate = {
                value: metadata,
                version: expectedVersion + 1
            };
            const updatePayload = buildUpdateSessionUpdate(sid, updSeq, randomKeyNaked(12), metadataUpdate);
            eventRouter.emitUpdate({
                userId,
                payload: updatePayload,
                recipientFilter: { type: 'all-interested-in-session', sessionId: sid }
            });
            void notifySharedSession(userId, sid);

            // Send success response with new version via callback
            callback({ result: 'success', version: expectedVersion + 1, metadata: metadata });
        } catch (error) {
            log({ module: 'websocket', level: 'error' }, `Error in update-metadata: ${error}`);
            if (callback) {
                callback({ result: 'error' });
            }
        }
    });

    socket.on('update-state', async (data: any, callback: (response: any) => void) => {
        try {
            const { sid, agentState, expectedVersion } = data;

            // Validate input
            if (!sid || (typeof agentState !== 'string' && agentState !== null) || typeof expectedVersion !== 'number') {
                if (callback) {
                    callback({ result: 'error' });
                }
                return;
            }

            // Resolve session
            const session = await db.session.findUnique({
                where: {
                    id: sid,
                    accountId: userId
                }
            });
            if (!session) {
                callback({ result: 'error' });
                return null;
            }

            // Check version
            if (session.agentStateVersion !== expectedVersion) {
                callback({ result: 'version-mismatch', version: session.agentStateVersion, agentState: session.agentState });
                return null;
            }

            // Update agent state
            const { count } = await db.session.updateMany({
                where: { id: sid, agentStateVersion: expectedVersion },
                data: {
                    agentState: agentState,
                    agentStateVersion: expectedVersion + 1
                }
            });
            if (count === 0) {
                callback({ result: 'version-mismatch', version: session.agentStateVersion, agentState: session.agentState });
                return null;
            }

            // Generate session agent state update
            const updSeq = await allocateUserSeq(userId);
            const agentStateUpdate = {
                value: agentState,
                version: expectedVersion + 1
            };
            const updatePayload = buildUpdateSessionUpdate(sid, updSeq, randomKeyNaked(12), undefined, agentStateUpdate);
            eventRouter.emitUpdate({
                userId,
                payload: updatePayload,
                recipientFilter: { type: 'all-interested-in-session', sessionId: sid }
            });

            // Send success response with new version via callback
            callback({ result: 'success', version: expectedVersion + 1, agentState: agentState });
            notifySessionAgentStateUpdated({ userId, sessionId: sid, agentState });
        } catch (error) {
            log({ module: 'websocket', level: 'error' }, `Error in update-state: ${error}`);
            if (callback) {
                callback({ result: 'error' });
            }
        }
    });
    socket.on('session-alive', async (data: {
        sid: string;
        time: number;
        thinking?: boolean;
        rssBytes?: number;
    }) => {
        try {
            // Track metrics
            websocketEventsCounter.inc({ event_type: 'session-alive', ...labels });
            sessionAliveEventsCounter.inc();

            // Basic validation
            if (!data || typeof data.time !== 'number' || !data.sid) {
                return;
            }

            let t = data.time;
            if (t > Date.now()) {
                t = Date.now();
            }
            if (t < Date.now() - 1000 * 60 * 10) {
                return;
            }

            const { sid, thinking } = data;

            // Check session validity using cache
            const isValid = await activityCache.isSessionValid(sid, userId);
            if (!isValid) {
                return;
            }

            // Queue database update (will only update if time difference is significant)
            activityCache.queueSessionUpdate(sid, t);
            recordSessionActivitySample({ sessionId: sid, accountId: userId, thinking: Boolean(thinking) });
            if (typeof data.rssBytes === 'number' && Number.isFinite(data.rssBytes) && data.rssBytes > 0) {
                recordSessionMemorySample({ sessionId: sid, accountId: userId, rssBytes: data.rssBytes });
            }

            // Emit session activity update
            const sessionActivity = buildSessionActivityEphemeral(sid, true, t, thinking || false);
            eventRouter.emitEphemeral({
                userId,
                payload: sessionActivity,
                recipientFilter: { type: 'user-scoped-only' }
            });
        } catch (error) {
            log({ module: 'websocket', level: 'error' }, `Error in session-alive: ${error}`);
        }
    });

    const receiveMessageLock = new AsyncLock();
    socket.on('message', async (data: any) => {
        await receiveMessageLock.inLock(async () => {
            try {
                websocketEventsCounter.inc({ event_type: 'message', ...labels });
                const { sid, message, localId } = data;

                log({ module: 'websocket' }, `Received message from socket ${socket.id}: sessionId=${sid}, messageLength=${message.length} bytes, connectionType=${connection.connectionType}, connectionSessionId=${connection.connectionType === 'session-scoped' ? connection.sessionId : 'N/A'}`);

                // Resolve session
                const session = await db.session.findUnique({
                    where: { id: sid, accountId: userId }
                });
                if (!session) {
                    return;
                }
                const isWebOrUserScoped = connection.connectionType === 'user-scoped' || socket.data?.authKind === 'web';
                const payloadBytes = typeof message === 'string' ? Buffer.byteLength(message, 'utf8') : 0;
                recordAccountTraffic({
                    accountId: userId,
                    rxBytes: isWebOrUserScoped ? payloadBytes : 0,
                    txBytes: !isWebOrUserScoped && connection.connectionType === 'session-scoped' ? payloadBytes : 0,
                    countRequest: isWebOrUserScoped,
                });

                // Authoritative fail-closed server-side prompt guardrails & model policy check
                if (isWebOrUserScoped && multiAccountEnabled() && typeof message === 'string') {
                    try {
                        await enforceEncryptedUserMessageGovernance({
                            accountId: userId,
                            sessionId: sid,
                            sessionMetadata: session.metadata,
                            sessionDataEncryptionKey: session.dataEncryptionKey,
                            ciphertexts: [message],
                            requireUserRole: true,
                        });
                    } catch (err) {
                        if (err instanceof AccessError) {
                            socket.emit('lmc-policy-blocked', { sid, code: err.code, error: err.message });
                            return;
                        }
                        socket.emit('lmc-policy-blocked', { sid, code: 'policy_unverifiable', error: '无法完成消息合规校验，已阻止发送' });
                        return;
                    }
                }
                // A turn typed in the web or the app is never a robot turn, even on a session a robot also answers.
                if (isWebOrUserScoped) clearActiveBotTurnChannel(sid);
                let useLocalId = typeof localId === 'string' ? localId : null;

                // Create encrypted message
                const msgContent: PrismaJson.SessionMessageContent = {
                    t: 'encrypted',
                    c: message
                };

                // Resolve seq
                const updSeq = await allocateUserSeq(userId);
                const msgSeq = await allocateSessionSeq(sid);

                // Check if message already exists
                if (useLocalId) {
                    const existing = await db.sessionMessage.findFirst({
                        where: { sessionId: sid, localId: useLocalId }
                    });
                    if (existing) {
                        return { msg: existing, update: null };
                    }
                }

                // Create message
                const msg = await db.sessionMessage.create({
                    data: {
                        sessionId: sid,
                        seq: msgSeq,
                        content: msgContent,
                        localId: useLocalId
                    }
                });

                // Emit new message update to relevant clients
                const updatePayload = buildNewMessageUpdate(msg, sid, updSeq, randomKeyNaked(12));
                eventRouter.emitUpdate({
                    userId,
                    payload: updatePayload,
                    recipientFilter: { type: 'all-interested-in-session', sessionId: sid },
                    skipSenderConnection: connection
                });
            } catch (error) {
                log({ module: 'websocket', level: 'error' }, `Error in message handler: ${error}`);
            }
        });
    });

    socket.on('session-end', async (data: {
        sid: string;
        time: number;
    }) => {
        try {
            const { sid, time } = data;
            let t = time;
            if (typeof t !== 'number') {
                return;
            }
            if (t > Date.now()) {
                t = Date.now();
            }
            if (t < Date.now() - 1000 * 60 * 10) { // Ignore if time is in the past 10 minutes
                return;
            }

            // Resolve session
            const session = await db.session.findUnique({
                where: { id: sid, accountId: userId }
            });
            if (!session) {
                return;
            }

            activityCache.clearSessionUpdates(sid);
            clearSessionTelemetrySample(sid);

            // Update last active at
            await db.session.update({
                where: { id: sid },
                data: { lastActiveAt: new Date(t), active: false }
            });

            // Best-effort belt-and-braces cleanup: a `queued` refresh only lives in the
            // exiting runner's memory and can never run after session-end (unlike `refreshing`,
            // which belongs to the daemon handoff). Also clear orphaned `claudeNativeActive`.
            if (session.dataEncryptionKey && session.metadata) {
                try {
                    const meta = await db.$transaction((tx) => lmcAuth.withResourceKey(
                        tx,
                        { accountId: userId, ownerKey: new Uint8Array(session.dataEncryptionKey!), keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, session.metadata),
                    )) as Record<string, unknown> | null;
                    if (meta && typeof meta === 'object' && !Array.isArray(meta)
                        && (meta.sessionConfigState === 'queued' || meta.claudeNativeActive === true)) {
                        const nextMeta: Record<string, unknown> = { ...meta };
                        if (nextMeta.sessionConfigState === 'queued') {
                            nextMeta.sessionConfigState = 'applied';
                            delete nextMeta.sessionConfigError;
                            delete nextMeta.sessionConfigErrorKind;
                            delete nextMeta.sessionConfigStage;
                            delete nextMeta.sessionConfigRequestedAt;
                            delete nextMeta.sessionConfigUpdatedAt;
                            delete nextMeta.sessionConfigBackgroundWork;
                        }
                        if (nextMeta.claudeNativeActive === true) {
                            nextMeta.claudeNativeActive = false;
                        }
                        const encrypted = await db.$transaction((tx) => lmcAuth.withResourceKey(
                            tx,
                            { accountId: userId, ownerKey: new Uint8Array(session.dataEncryptionKey!), keyMode: 'sealed' },
                            (key) => encryptResourceJson(key, nextMeta),
                        ));
                        const nextVersion = session.metadataVersion + 1;
                        const updated = await db.session.updateMany({
                            where: { id: sid, metadataVersion: session.metadataVersion },
                            data: { metadata: encrypted, metadataVersion: nextVersion },
                        });
                        if (updated.count > 0) {
                            const updSeq = await allocateUserSeq(userId);
                            const updatePayload = buildUpdateSessionUpdate(
                                sid,
                                updSeq,
                                randomKeyNaked(12),
                                { value: encrypted, version: nextVersion },
                            );
                            eventRouter.emitUpdate({
                                userId,
                                payload: updatePayload,
                                recipientFilter: { type: 'all-interested-in-session', sessionId: sid },
                                skipSenderConnection: connection,
                            });
                        }
                    }
                } catch {
                    // Best-effort cleanup only; never block session-end.
                }
            }

            // Emit session activity update
            const sessionActivity = buildSessionActivityEphemeral(sid, false, t, false);
            eventRouter.emitEphemeral({
                userId,
                payload: sessionActivity,
                recipientFilter: { type: 'user-scoped-only' }
            });
        } catch (error) {
            log({ module: 'websocket', level: 'error' }, `Error in session-end: ${error}`);
        }
    });

}
