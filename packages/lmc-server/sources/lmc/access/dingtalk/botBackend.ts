import { randomUUID } from 'node:crypto';
import { db } from '@/storage/db';
import { allocateSessionSeqBatch, allocateUserSeq } from '@/storage/seq';
import { randomKeyNaked } from '@/utils/randomKeyNaked';
import { buildNewMessageUpdate, eventRouter } from '@/app/events/eventRouter';
import { lmcAuth } from '../../auth';
import { createClusterRun } from '../clusterDispatch';
import { resolveClusterAllowedEngines } from '../clusterRuntime';
import { authorizeDeviceRun } from '../deviceRuns';
import { memberPolicyStore, resolveEffectiveMemberPolicy } from '../memberPolicies';
import { enforceEncryptedUserMessageGovernance } from '../messageGovernance';
import { AccessError, type AccountRole } from '../policy';
import { decryptResourceJson, encryptResourceJson } from '../resourceCrypto';
import { accessTransaction } from '../transaction';
import type { DingtalkBotBackend } from './botBridge';
import type { DingtalkClient } from './client';
import type { DingtalkBotEngine } from './config';
import { prismaDingtalkRepo } from './repo';

/**
 * Production side of the robot bridge: bindings and accounts in the database, sessions on the
 * compute cluster through the shared dispatch helper, and messages through the same governance,
 * storage and event path a message typed in the web app takes.
 */
export function createDingtalkBotBackend(deps: {
    /** The cached DingTalk client for the current credentials, or null while none are configured. */
    client: () => DingtalkClient | null;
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
                db.lmcDeviceRun.findUnique({ where: { sessionId }, select: { accountId: true, engine: true } }),
            ]);
            return Boolean(session?.active && session.dataEncryptionKey && run && run.accountId === accountId && run.engine === engine);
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
                },
                botContext: input.botContext,
            });
            return { sessionId: result.sessionId };
        },
        async postUserMessage(input) {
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
