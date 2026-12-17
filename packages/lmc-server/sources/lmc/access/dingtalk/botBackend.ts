import { randomUUID } from 'node:crypto';
import { db } from '@/storage/db';
import { allocateSessionSeqBatch, allocateUserSeq } from '@/storage/seq';
import { randomKeyNaked } from '@/utils/randomKeyNaked';
import { buildNewMessageUpdate, eventRouter } from '@/app/events/eventRouter';
import { isLocalStorage, putLocalFile, s3bucket, s3client } from '@/storage/files';
import { lmcAuth } from '../../auth';
import { createClusterRun } from '../clusterDispatch';
import { loadClusterNodes, resolveClusterAllowedEngines } from '../clusterRuntime';
import { DEFAULT_CLUSTER_POOL_ID } from '../clusterStore';
import { evaluatePromptGuardrails } from '../promptGuardrails';
import { SHARED_MACHINE_ENGINES } from '../policy';
import { prismaDepartmentStore, resolveAccountDepartment, resolveDepartmentFromDeptIds } from './departments';
import { isMachineInAccountPool, resolveAccountClusterPoolId } from '../clusterPools';
import { clusterStore } from '../clusterStore';
import { authorizeDeviceRun } from '../deviceRuns';
import { memberPolicyStore, resolveEffectiveMemberPolicy } from '../memberPolicies';
import { enforceEncryptedUserMessageGovernance } from '../messageGovernance';
import { AccessError, type AccountRole } from '../policy';
import { decryptResourceJson, encryptResourceJson } from '../resourceCrypto';
import { botScopeFromSessionMetadata } from '../runtimeScope';
import { accessTransaction } from '../transaction';
import { botPermissionMode, type BotRecentSession, type DingtalkBotBackend } from './botBridge';
import { buildBotFileRecord, deriveSessionBlobKey, encryptSessionBlob, newSessionAttachmentRef } from './botMedia';
import type { DingtalkClient } from './client';
import type { DingtalkBotEngine } from './config';
import { prismaDingtalkRepo } from './repo';

/**
 * Production side of the robot bridge: bindings and accounts in the database, sessions on the
 * compute cluster through the shared dispatch helper, and messages through the same governance,
 * storage and event path a message typed in the web app takes.
 */
/**
 * The account that hosts every unified group session: the first enabled admin, by creation time
 * then id, so the choice is stable across restarts. Null when no admin is enabled.
 */
export async function resolveGroupBotHostAccount(): Promise<string | null> {
    const host = await db.account.findFirst({
        where: { role: 'admin', enabled: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { id: true },
    });
    return host?.id ?? null;
}

/**
 * Nodes a shared group session may run on: the `default` pool, or every cluster node when that
 * pool is empty, so a company-wide group is never tied to one department's private pool.
 */
async function loadGroupSessionNodes() {
    const shared = await loadClusterNodes({ poolId: DEFAULT_CLUSTER_POOL_ID });
    return shared.length > 0 ? { poolId: DEFAULT_CLUSTER_POOL_ID as string | null, nodes: shared } : { poolId: null, nodes: await loadClusterNodes() };
}

export function createDingtalkBotBackend(deps: {
    /** The cached DingTalk client for the current credentials, or null while none are configured. */
    client: () => DingtalkClient | null;
    /** Organisation of the company robot, for storing departments seen in group chats. */
    corpId?: () => string | null;
    onSuspended?: (accountId: string) => void;
}): DingtalkBotBackend {
    const requireSession = async (accountId: string, sessionId: string) => {
        const session = await db.session.findFirst({
            where: { id: sessionId, accountId },
            select: { id: true, metadata: true, dataEncryptionKey: true },
        });
        if (!session?.dataEncryptionKey) throw new AccessError(409, 'session_unavailable', '当前会话不可用，请发送 /new 重新开始。');
        return { id: session.id, metadata: session.metadata, dataEncryptionKey: session.dataEncryptionKey };
    };

    return {
        async findSender(corpId, userId) {
            const row = await db.lmcDingtalkBinding.findUnique({
                where: { corpId_userId: { corpId, userId } },
                include: { account: { select: { id: true, role: true, enabled: true } } },
            });
            if (!row) return null;
            return {
                accountId: row.accountId,
                role: row.account.role as AccountRole,
                enabled: row.account.enabled,
                approvalPending: memberPolicyStore.isApprovalPending(row.accountId),
                unionId: row.unionId,
                offboardedAt: row.offboardedAt,
                lastCheckedAt: row.lastCheckedAt,
            };
        },
        async resolveGroupHost() {
            const accountId = await resolveGroupBotHostAccount();
            if (!accountId) return null;
            const { nodes } = await loadGroupSessionNodes();
            const online = nodes.filter((node) => node.active);
            return {
                accountId,
                availableEngines: SHARED_MACHINE_ENGINES.filter((engine) => online.some((node) => node.cliAvailability[engine] === true)) as DingtalkBotEngine[],
            };
        },
        async lookupEmployee(staffId) {
            const client = deps.client();
            if (!client) return { kind: 'unknown' };
            const live = await client.memberStatus(staffId);
            if (live.kind !== 'active') return live.kind === 'gone' ? { kind: 'gone' } : { kind: 'unknown' };
            const corpId = deps.corpId?.() ?? null;
            const department = corpId
                ? await resolveDepartmentFromDeptIds({ client, corpId, deptIds: live.deptIds, store: prismaDepartmentStore() }).catch(() => null)
                : null;
            return { kind: 'active', name: live.name ?? null, department };
        },
        resolveDepartment: (accountId) => resolveAccountDepartment(accountId),
        async findOwner(accountId) {
            const row = await db.lmcDingtalkBinding.findUnique({
                where: { accountId },
                include: { account: { select: { id: true, role: true, enabled: true } } },
            });
            if (!row) return null;
            return {
                accountId: row.accountId,
                role: row.account.role as AccountRole,
                enabled: row.account.enabled,
                approvalPending: memberPolicyStore.isApprovalPending(row.accountId),
                unionId: row.unionId,
                offboardedAt: row.offboardedAt,
                lastCheckedAt: row.lastCheckedAt,
                corpId: row.corpId,
                userId: row.userId,
            };
        },
        async memberStatus(userId, unionId) {
            const client = deps.client();
            return client ? client.memberStatus(userId, unionId) : { kind: 'unknown' };
        },
        touchChecked: (accountId, at) => prismaDingtalkRepo.touchChecked([accountId], at),
        async suspendForOffboarding(accountId) {
            if (await prismaDingtalkRepo.suspendForOffboarding(accountId, { trigger: 'login' })) deps.onSuspended?.(accountId);
        },
        async resolveAccess(accountId, role) {
            return {
                allowedEngines: (await resolveClusterAllowedEngines(accountId)) as DingtalkBotEngine[],
                policy: resolveEffectiveMemberPolicy(accountId, role),
            };
        },
        /** Only a session whose runner is alive is continued; anything else starts a fresh one. */
        async isSessionUsable(accountId, sessionId, engine) {
            const [session, run] = await Promise.all([
                db.session.findFirst({ where: { id: sessionId, accountId }, select: { active: true, dataEncryptionKey: true } }),
                db.lmcDeviceRun.findUnique({ where: { sessionId }, select: { accountId: true, engine: true, machineId: true } }),
            ]);
            if (!(session?.active && session.dataEncryptionKey && run && run.accountId === accountId && run.engine === engine)) return false;
            // v2.10.50: a chat left on a machine outside the member's compute pool starts afresh inside it.
            if (clusterStore.getMachineMode(run.machineId) !== 'cluster' || !clusterStore.hasCustomPools()) return true;
            const account = await db.account.findUnique({ where: { id: accountId }, select: { role: true } });
            if (!account) return false;
            return isMachineInAccountPool(run.machineId, await resolveAccountClusterPoolId(accountId, account.role));
        },
        async createSession(input) {
            const result = await createClusterRun({
                actor: { userId: input.accountId, role: input.role },
                sessionRole: 'interactive',
                request: {
                    requestId: randomUUID(),
                    engine: input.routing.engine,
                    title: input.title,
                    ...(input.routing.model ? { modelMode: input.routing.model } : {}),
                    ...(input.routing.effort ? { effortLevel: input.routing.effort } : {}),
                    ...(input.routing.fastMode ? { fastMode: true } : {}),
                    // Autonomous mode is derived here from the chat type, not taken on trust: a group
                    // session never gets it, whatever the caller passed.
                    ...(input.permissionMode && input.botContext.mode === 'dm' && !input.sharedGroup
                        ? { permissionMode: botPermissionMode(false, input.routing.engine) }
                        : {}),
                },
                botContext: input.botContext,
                // Only a shared group session leaves the actor's own pool, and only for the shared one.
                ...(input.sharedGroup && input.botContext.mode === 'group' ? { poolId: (await loadGroupSessionNodes()).poolId } : {}),
            });
            return { sessionId: result.sessionId };
        },
        async postUserMessage(input) {
            // A shared group session runs on an admin account, whose own prompt review is off: what a
            // group member typed is reviewed at the strict member level before anything else happens.
            if (input.strictReview) {
                const decision = evaluatePromptGuardrails({ text: input.strictReview.text, level: 'strict', engine: input.strictReview.engine, actorRole: 'member' });
                if (decision.blocked) throw new AccessError(403, 'prompt_blocked', decision.message ?? '这条消息未通过内容安全检查，请调整后重试。');
            }
            const session = await requireSession(input.accountId, input.sessionId);
            // Same gate a web message passes: the member must still be allowed on that machine and engine.
            await accessTransaction((tx) => authorizeDeviceRun(tx, input.sessionId));
            const ciphertext = await db.$transaction((tx) => lmcAuth.withResourceKey(
                tx,
                { accountId: input.accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                (key) => encryptResourceJson(key, input.record),
            ));
            // Prompt and model governance first; a refused message is never stored.
            await enforceEncryptedUserMessageGovernance({
                accountId: input.accountId,
                sessionId: input.sessionId,
                sessionMetadata: session.metadata,
                sessionDataEncryptionKey: session.dataEncryptionKey,
                ciphertexts: [ciphertext],
                requireUserRole: true,
            });
            const message = await db.$transaction(async (tx) => {
                const [seq] = await allocateSessionSeqBatch(input.sessionId, 1, tx);
                return tx.sessionMessage.create({
                    data: { sessionId: input.sessionId, localId: input.record.localKey, seq, content: { t: 'encrypted', c: ciphertext } },
                });
            });
            eventRouter.emitUpdate({
                userId: input.accountId,
                payload: buildNewMessageUpdate(message, input.sessionId, await allocateUserSeq(input.accountId), randomKeyNaked(12)),
                recipientFilter: { type: 'all-interested-in-session', sessionId: input.sessionId },
            });
            return { seq: message.seq };
        },
        /**
         * Stores the files of a single-chat message as session attachments, the way the web app
         * does: encrypted with the session's blob key, kept at `sessions/<sid>/attachments/<uuid>.enc`
         * and announced by an encrypted `file` event. The bytes are written outside any transaction.
         */
        async postAttachments(input) {
            const session = await requireSession(input.accountId, input.sessionId);
            // Same gate a web message passes: the member must still be allowed on that machine and engine.
            await accessTransaction((tx) => authorizeDeviceRun(tx, input.sessionId));
            const sealed = await db.$transaction((tx) => lmcAuth.withResourceKey(
                tx,
                { accountId: input.accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                (key) => {
                    // Second lock on the group rule: a session marked as a group session takes no files,
                    // and one whose marker cannot be read is treated as one.
                    let scope: ReturnType<typeof botScopeFromSessionMetadata>;
                    try {
                        scope = botScopeFromSessionMetadata(decryptResourceJson(key, session.metadata));
                    } catch {
                        scope = { botMode: 'group' };
                    }
                    if (scope?.botMode !== 'dm') throw new AccessError(403, 'attachments_forbidden', '当前会话不能接收附件。');
                    const blobKey = deriveSessionBlobKey(key);
                    try {
                        return input.files.map((file) => {
                            const ref = newSessionAttachmentRef(input.sessionId);
                            return {
                                ref,
                                blob: Buffer.from(encryptSessionBlob(file.bytes, blobKey)),
                                ciphertext: encryptResourceJson(key, buildBotFileRecord({ ref, file, size: file.bytes.byteLength, now: Date.now() })),
                            };
                        });
                    } finally {
                        blobKey.fill(0);
                    }
                },
            ));
            for (const item of sealed) {
                if (isLocalStorage()) await putLocalFile(item.ref, item.blob);
                else await s3client.putObject(s3bucket, item.ref, item.blob, item.blob.length);
                const message = await db.$transaction(async (tx) => {
                    const [seq] = await allocateSessionSeqBatch(input.sessionId, 1, tx);
                    return tx.sessionMessage.create({
                        data: { sessionId: input.sessionId, localId: randomUUID(), seq, content: { t: 'encrypted', c: item.ciphertext } },
                    });
                });
                eventRouter.emitUpdate({
                    userId: input.accountId,
                    payload: buildNewMessageUpdate(message, input.sessionId, await allocateUserSeq(input.accountId), randomKeyNaked(12)),
                    recipientFilter: { type: 'all-interested-in-session', sessionId: input.sessionId },
                });
            }
            return { count: sealed.length };
        },
        /** The account's own sessions only, running or ended, newest first; a title that cannot be read is null. */
        async listRecentSessions(accountId, limit) {
            const rows = await db.session.findMany({
                where: { accountId },
                orderBy: { updatedAt: 'desc' },
                take: Math.max(1, Math.min(20, Math.floor(limit))),
                select: { id: true, active: true, updatedAt: true, metadata: true, dataEncryptionKey: true },
            });
            const recent: BotRecentSession[] = [];
            for (const row of rows) {
                let title: string | null = null;
                if (row.dataEncryptionKey) {
                    const ownerKey = row.dataEncryptionKey;
                    try {
                        const meta = await db.$transaction((tx) => lmcAuth.withResourceKey(
                            tx,
                            { accountId, ownerKey, keyMode: 'sealed' },
                            (key) => decryptResourceJson(key, row.metadata),
                        )) as { name?: unknown; summary?: { text?: unknown } } | null;
                        const text = typeof meta?.summary?.text === 'string' && meta.summary.text ? meta.summary.text : meta?.name;
                        title = typeof text === 'string' && text ? text.slice(0, 200) : null;
                    } catch {
                        title = null;
                    }
                }
                recent.push({ sessionId: row.id, title, active: row.active, updatedAt: row.updatedAt.getTime() });
            }
            return recent;
        },
        async openSessionReader(accountId, sessionId) {
            const session = await requireSession(accountId, sessionId);
            // One unwrap per turn instead of one per streamed message; the copy is wiped on close.
            const key = await db.$transaction((tx) => lmcAuth.withResourceKey(
                tx,
                { accountId, ownerKey: session.dataEncryptionKey, keyMode: 'sealed' },
                (sessionKey) => new Uint8Array(sessionKey),
            ));
            return {
                decrypt: (ciphertext) => decryptResourceJson(key, ciphertext),
                close: () => { key.fill(0); },
            };
        },
        subscribe: (sessionId, listener) => eventRouter.subscribeSessionObserver(sessionId, listener),
        async getAppToken() {
            const client = deps.client();
            if (!client) throw new Error('DingTalk credentials unavailable');
            return client.getAppToken();
        },
    };
}
