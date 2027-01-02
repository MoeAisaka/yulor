import { excludedWorkTag, workSummary } from './liaison/workSafety';
import { readableSource } from './specialists/inheritance';
import { getActiveGroupSpeakerAccountId, hasLiveGroupSpeaker } from './access/dingtalk/botTurnAttribution';
import { businessSummary } from './specialists/boundContext';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { SharedRuntimeSchema } from 'lmc-wire';
import { db } from '@/storage/db';
import { getPublicUrl } from '@/storage/files';
import { lmcAuth, authRevocations } from './auth';
import {
    getFirstRunSetupStatus,
    markFirstRunSetupCompleted,
    verifyFirstRunSetupToken,
} from './firstRunSetup';
import { registerLmcIdentityRoute } from './identityRoute';
import { registerInternalIdentityRoutes } from './internalIdentityRoute';
import { isPendingApprovalBlocked } from './access/pendingApproval';
import { registerHostPoolPeersRoute } from './hostPoolPeers';
import { readSessionCookies, resolveSessionCookieCredentials } from './sessionCookies';
import { registerAccountRoutes } from './access/routes';
import { accountsService } from './access/accounts';
import { registerResourceRoutes } from './access/resourceRoutes';
import { registerCommandRoutes } from './access/commandRoutes';
import { buildMemberCloudNodeLabelMap, createAndDispatchSharedWorkerRun, filterListableSharedMachineIds, registerDeviceRunRoutes, resolveClusterMachineEngines, resumeSharedWorkerRun } from './access/deviceRuns';
import { collectRegisteredAgentHostTargets, resolveAllowedPersonalPrivateIps } from './access/forbiddenAgentHosts';
import { clusterStore } from './access/clusterStore';
import { clusterPoolLoadOpts, poolAllowsFallbackToDefault, resolveAccountClusterPoolAccess } from './access/clusterPools';
import { createClusterRun } from './access/clusterDispatch';
import { aggregateClusterPoolLoadBreakdown, loadClusterNodes, resolveClusterAllowedEngines } from './access/clusterRuntime';
import { createClusterHealthAlerts } from './access/clusterHealthAlerts';
import { registerClusterRoutes } from './access/clusterRoutes';
import { registerBrowserCookieRoutes } from './access/browserCookieRoutes';
import { multiAccountEnabled, resourcesService } from './access/resources';
import { confidentialScopeFromSessionMetadata, isConfidentialSession, isConfidentialSessionTag } from './access/confidentialSession';
import { compactExecutiveTranscriptTurns } from './liaison/executiveMemberSessions';
import { notifyAccountAccessChanged, notifyInboxChanged, notifyLiaisonChanged, notifySpecialistsChanged } from './access/sessionNotifications';
import { assertModelSelectionAllowed, memberPolicyStore, resolveEffectiveMemberPolicy } from './access/memberPolicies';
import { isUserActive } from '@/app/push/focusTracker';
import { setSessionDingtalkNotifier, type SessionDingtalkNotifier } from '@/app/push/pushDispatch';
import { prismaWebPushRepo } from '@/app/push/webPushRepo';
import { deliverWebPush } from '@/app/push/webPushSend';
import { loadAccountAudienceContext } from './marketplace/audienceContext';
import { registerMemoryRoutes } from './memory/routes';
import { relayMemory } from './memory/operations';
import { memoryRuntime, memoryRevision } from './memory/runtime';
import { registerMarketplaceRoutes } from './marketplace/routes';
import { loadParallelEvents } from './leaderboard/parallelEvents';
import { registerLeaderboardRoutes } from './leaderboard/routes';
import { registerHonorRoutes } from './honors/routes';
import { createLeaderboardUsageBucketLoader, setLeaderboardUsageCacheInvalidator } from './leaderboard/usageBucketLoader';
import { externalUsageStore } from './leaderboard/externalUsageStore';
import { registerFeedbackRoutes } from './feedback/routes';
import { feedbackStore } from './feedback/store';
import { registerMissionRoutes } from './missions/routes';
import { hasDispatchedWorker } from './missions/pacingScheduler';
import { missionStore } from './missions/store';
import { registerVoiceRoutes } from './voice/routes';
import { registerNotificationRoutes } from './notifications/routes';
import { notificationInboxStore } from './notifications/inboxStore';
import { briefingStore, type ExecutiveTopologySummary } from './briefings/store';
import {
    checkExecutiveCoreResourcesAndAlert,
    hydrateExecutiveHomeConfig,
    startExecutiveStabilitySampler,
    type LiveGatewayHealthSample,
    type LiveMachineTelemetrySample,
    type LiveNodeThroughputSample,
} from './briefings/executiveHomeRuntime';
import { collectControlPlaneServerHealth } from './access/serverHealth';
import { getFleetLiveConcurrencySnapshot, queryFleetTrafficRange } from './access/userTelemetry';
import {
    buildMemberUsageSummary,
    type UsageHighlightCandidate,
} from './briefings/memberUsageSummary';
import {
    notifyCommunityPostFeatured,
    notifyCommunityPostReply,
    notifyFeedbackProgress,
    notifyMarketplaceComment,
    notifyMarketplacePendingReview,
    notifyMarketplaceReviewOutcome,
    notifyMissionApprovalRequired,
    notifyNewProductFeedback,
    notifyDingtalkGroupAllowlistRequest,
    notifyPendingMemberApproval,
    notifySessionEventDingtalk,
    notifyConsoleDm,
    notifySpecialMedalGranted,
    notifyWorkshopReviewed,
    notifyWorkshopRoyaltyEarned,
    notifyWorkshopSubmitted,
    type NotificationRecipient,
    type UnifiedNotifierDeps,
} from './notifications/service';
import { AccessError, canExecuteMachine, canExecuteMachineEngine } from './access/policy';
import { parseRuntimeScope, type RuntimeScope } from './access/runtimeScope';
import { hasLiveWorkerRunner, hasOnlineMachineRpc, ownerMachineRpcTarget, ownerSessionRpcTarget, sharedMachineTarget } from './access/execution';
import { decryptResourceJson, encryptResourceJson } from './access/resourceCrypto';
import { registerHostNetworkRoutes } from './hostNetworkRoutes';
import { registerTrafficEgressRoutes } from './access/trafficEgressRoutes';
import { registerMigrationBundleRoutes } from './access/migrationBundleRoutes';
import { frameExternalWebhookPrompt, registerBotTriggerRoutes, WEBHOOK_DISPATCH_PERMISSION_MODE } from './botTriggerRoutes';
import {
    pickTargetMachineFromMatches,
    registerOrchestrationSpawnRoutes,
    type ResolvedTargetMachine,
} from './orchestrationSpawnRoutes';
import type { Prisma } from '@/generated/client';
import { createDingtalkClient, type DingtalkCredentials, type DingtalkClient, type FetchLike } from './access/dingtalk/client';
import { dingtalkConfigView, rememberDingtalkAllowedGroupName, resolveDingtalkRuntime, signDingtalkApproval, updateDingtalkConfig } from './access/dingtalk/config';
import { prismaDingtalkRepo } from './access/dingtalk/repo';
import { createDingtalkService } from './access/dingtalk/service';
import { dingtalkLoginOptions, executeDingtalkGroupApproval, registerDingtalkRoutes } from './access/dingtalk/routes';
import { registerDingtalkForwardRoutes } from './access/dingtalk/forwardRoutes';
import { isNativeResourceHubEnabled, isResourceHubConfigured } from './resourceHub/config';
import { extractReadableTextFromHtml, readNativeHtmlAsset } from './resourceHub/nativeHtmlAssets';
import { isComposerPredictLlmConfigured } from './marketplace/composerPredict';
import { nativeResourceHubStore } from './resourceHub/nativeStore';
import { registerResourceHubRoutes } from './resourceHub/routes';
import { isIsolatedAppsHostRequest, resolveIsolatedAppsOrigin } from './resourceHub/isolatedAppsOrigin';
import { registerLiaisonAndExecutiveRoutes } from './liaison/routes';
import { scrubLiaisonText, teamLiaisonStore } from './liaison/store';
import { parseStoredRoutinesBuffer } from '@/app/api/routes/kvRoutes';
import { loadSharedSessionGrants } from './access/sessions';
import { marketplaceStore } from './marketplace/store';
import {
    notifyLiaisonApprovalRequired,
    notifyLiaisonAutoAnswered,
    notifyLiaisonReplyReceived,
    notifySpecialistApprovalRequired,
    notifySpecialistRunFinished, scheduledIncidentGate, notifyScheduledIncident,
} from './notifications/service';
import { guardChildCompletion, reconcileChildSlots, cleanupChildWorkers, cleanupMemberRunWorkspace, retireChildWorker, stopSpecialistSession } from './specialists/workerCleanup';
import { canMintLead, requireLeadRun } from './specialists/leadWorkers';
import { clusterBreakers, engineBreakerKey, machineBreakerKey } from './access/clusterScheduler';
import { dispatchEngines, filterDispatchGrant, canUseChildMachine, childSlots, reserveChildSlot, resolveChildPermissionMode, sharedLeadAudience, executionDigest } from './specialists/leadPolicy';
import { createDingtalkQueue } from './access/dingtalk/durableQueue';
import { deliverSpecialistReceipt } from './specialists/receipts';
import { recoverSpecialistReuse } from './specialists/continuation';
import { specialistToolchainGrant, specialistWorkspacePolicy } from './specialists/workspace';
import { isCurrentGroupBinding } from './specialists/groupAccess';
import { isGroupPublicSpecialist } from './specialists/groupAccess';
import { hasPrimaryDispatchGrant, registerSpecialistRoutes, requireSpecialistChildEngine, type SpecialistRouteDeps } from './specialists/routes';
import { isOwnerExclusiveSpecialist, SPECIALIST_EFFORTS } from './specialists/types';
import { resolveSpecialistMemoryGrant } from './specialists/memoryPolicy';
import { indexIdentities, mayInspectIdentity, inspectableSpecialistSessions } from './specialists/identity';
import { specialistToolApprover, isSpecialistVisibleToAccount, specialistStore } from './specialists/store';
import {
    ensureSpecialistServiceAccount,
    isSpecialistServiceUsername,
    specialistServiceUsername,
    syncSpecialistServiceAccountProfile,
    withHumanAccountWhere,
} from './specialists/serviceAccount';
import { registerSessionCollaborationRoutes } from './collaboration';
import { accessTransaction } from './access/transaction';
import type { DingtalkMediaFetchLike } from './access/dingtalk/botReply';
import { readableFile } from './access/resources';
import { readableSession, visibleSessionRows } from './access/sessions';
import { createDingtalkBotBridge, type DingtalkGroupAllowlistRequest } from './access/dingtalk/botBridge';
import {
    buildResourceHubReviewCardDescriptor,
    buildSpecialistPublishCard,
    namedGroupApproval,
    groupAuthorization,
    selectApprovalChannel,
    type ApprovalCardDescriptor,
    buildSessionApprovalCardDescriptor,
    createDingtalkApprovalCardManager,
    dingtalkGroupTargetKey,
    setSessionAgentStateObserver,
    type ApprovalCardActionOutcome,
} from './access/dingtalk/approvalCards';
import { sendProactiveDmMarkdown, sendProactiveDmMessage, uploadDingtalkRobotMedia } from './access/dingtalk/botReply';
import { consoleNotificationRoute, incidentGate, lastConsoleReply } from './access/dingtalk/consoleEvents';
import { hasDmOrigin, getActiveBotTurnChannel } from './access/dingtalk/botTurnAttribution';
import { completedDmSources, consoleDmReceipt, readScopedDingtalkAsset } from './access/dingtalk/botAssets';
import { deliverRichReceipt } from './access/dingtalk/botPresentation';
import { createDingtalkBotBackend } from './access/dingtalk/botBackend';
import { onBeforeShutdown, onShutdown } from '@/utils/shutdown';
import { createDepartmentSyncCache, listKnownDepartments, prismaDepartmentStore, resolveAccountDepartments, resolveDepartmentFromDeptIds, syncAllDingtalkDepartments, syncMemberDepartment, type AccountDepartmentInfo } from './access/dingtalk/departments';
import { createPersonalBotManager, installPersonalBotManager, personalBotStore, uninstallPersonalBotManager } from './access/dingtalk/personalBots';
import { resolveDingtalkBotAccess, resolveTeamLiaisonEnabled } from './access/memberPolicies';
import type { AccountRole } from './access/policy';
import { createOidcClient, type OidcClient, type FetchLike as OidcFetchLike } from './access/oidc/client';
import { oidcConfigView, resolveOidcRuntime, updateOidcConfig, type OidcCredentials } from './access/oidc/config';
import { prismaOidcRepo } from './access/oidc/repo';
import { createOidcService } from './access/oidc/service';
import { registerOidcRoutes } from './access/oidc/routes';
import { registerBriefingRoutes } from './briefings/routes';
import { defaultSharedKnowledgeClient } from './briefings/sharedKnowledge';

const digest = (s:string)=>createHash('sha256').update(s).digest('hex');
function safeHexEqual(a: string, b: string): boolean {
    if (a.length !== b.length || a.length === 0) return false;
    return timingSafeEqual(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_IP_ATTEMPTS = 120;
const LOGIN_ACCOUNT_ATTEMPTS_PER_IP = 20;
const LOGIN_ACCOUNT_ATTEMPTS_GLOBAL = 100;
const PAIRING_RATE_WINDOW_MS = 5 * 60_000;
const PAIRING_REQUESTS_PER_IP = 200;
const PAIRING_POLLS_PER_IP = 3_600;
function checkRateBucket(
    map: Map<string, { count: number; until: number }>,
    key: string,
    maxAttempts: number,
    windowMs: number,
    maxBuckets = 10_000,
): boolean {
    const now = Date.now();
    if (map.size > 1000) {
        for (const [k, v] of map) if (v.until <= now) map.delete(k);
    }
    const existing = map.get(key);
    const bucket = existing && existing.until > now
        ? existing
        : { count: 0, until: now + windowMs };
    if (bucket.count >= maxAttempts) return false;
    if (!map.has(key) && map.size >= maxBuckets) {
        // Evict oldest bucket instead of globally locking out legitimate users.
        const oldest = map.keys().next().value;
        if (oldest !== undefined) map.delete(oldest);
    }
    bucket.count += 1;
    map.delete(key);
    map.set(key, bucket);
    return true;
}
// Specialist-only RPC fields are validated separately from the general shared-runtime wire contract.
const specialistRuntimeSchema = SharedRuntimeSchema.extend({
    specialistAdminExclusive: z.literal(true).optional(),
    specialistAdminToolchain: z.literal(true).optional(),
    specialistMemberRun: z.literal(true).optional(),
    managedDirectory: z.string().min(1).max(2048).optional(),
    isHrSpecialist: z.literal(true).optional(),
    allowChildWorkers: z.literal(true).optional(),
    specialistChildWorker: z.literal(true).optional(),
    parentSessionId: z.string().regex(/^[\w-]{1,191}$/).optional(),
});
const keySchema=z.string().regex(/^[A-Za-z0-9+/]{43}=$/);
const requestSchema=z.object({publicKey:keySchema,pollSecret:z.string().regex(/^[A-Za-z0-9_-]{43}$/),supportsV2:z.boolean().optional()});
const cookieTokens=(request:FastifyRequest)=>readSessionCookies(request.headers.cookie);
const bearer=(request:FastifyRequest)=>request.headers.authorization?.replace(/^Bearer /,'')||'';
const expired=(date:Date)=>date.getTime()<Date.now()-10*60_000;

export function lmcAuthRoutes(app:FastifyInstance<any, any, any, any>) {
    const origin=new URL(process.env.LMC_PUBLIC_ORIGIN||'http://127.0.0.1:4193').origin;
    // Shared DingTalk API client cache — hoisted so both DingTalk routes and unified proactive notifiers reuse it.
    let dingtalkClient: { key: string; client: DingtalkClient } | null = null;
    const dingtalkClientFor = (credentials: DingtalkCredentials) => {
        const key = digest(`${credentials.appKey}\u0000${credentials.appSecret}\u0000${credentials.corpId}`);
        if (dingtalkClient?.key !== key) dingtalkClient = { key, client: createDingtalkClient({ credentials, fetch: fetch as unknown as FetchLike }) };
        return dingtalkClient.client;
    };

    const personalBotAccess = async (accountId: string) => {
        const account = await db.account.findUnique({ where: { id: accountId }, select: { role: true, enabled: true } });
        if (!account) return null;
        const role = (multiAccountEnabled() ? account.role : 'admin') as AccountRole;
        return {
            role,
            enabled: account.enabled,
            approvalPending: role !== 'admin' && memberPolicyStore.isApprovalPending(accountId),
            ...resolveDingtalkBotAccess(role, memberPolicyStore.getDingtalkBotAccess(accountId)),
        };
    };
    const personalBotClients = new Map<string, { key: string; client: DingtalkClient }>();
    const personalBotAppTokenFor = (credentials: { appKey: string; appSecret: string; corpId: string }) => {
        const key = digest(`${credentials.appKey}\u0000${credentials.appSecret}`);
        let entry = personalBotClients.get(credentials.appKey);
        if (entry?.key !== key) {
            entry = { key, client: createDingtalkClient({ credentials, fetch: fetch as unknown as FetchLike }) };
            if (personalBotClients.size >= 500) personalBotClients.clear();
            personalBotClients.set(credentials.appKey, entry);
        }
        return entry.client.getAppToken();
    };
    const resolvePersonalBotCredentialsForAccount = async (accountId: string): Promise<DingtalkCredentials | null> => {
        const access = await personalBotAccess(accountId).catch(() => null);
        if (!access?.enabled || access.approvalPending || !access.personalBot) return null;
        const runtime = personalBotStore.runtime(accountId, true);
        return runtime.botActive && runtime.credentials ? runtime.credentials : null;
    };

    const hydrateNotificationRecipients = async (
        rows: Array<{ id: string; role: string }>,
        dtCorpId: string | null,
    ): Promise<NotificationRecipient[]> => {
        const multi = multiAccountEnabled();
        if (rows.length === 0) return [];
        const ids = rows.map((r) => r.id);
        let userByAccount = new Map<string, string>();
        if (dtCorpId) {
            const bindings = await db.lmcDingtalkBinding.findMany({
                where: { accountId: { in: ids }, corpId: dtCorpId, offboardedAt: null },
                select: { accountId: true, userId: true },
            });
            userByAccount = new Map(bindings.map((b) => [b.accountId, b.userId]));
        } else {
            // Fallback when the company robot is off: match bindings only for accounts with an active personal robot.
            const bindings = await db.lmcDingtalkBinding.findMany({
                where: { accountId: { in: ids }, offboardedAt: null },
                select: { accountId: true, corpId: true, userId: true },
            });
            const resolved = await Promise.all(bindings.map(async (b) => {
                const creds = await resolvePersonalBotCredentialsForAccount(b.accountId);
                if (!creds) return null;
                if (creds.corpId && b.corpId !== creds.corpId) return null;
                return [b.accountId, b.userId] as const;
            }));
            for (const entry of resolved) {
                if (entry) userByAccount.set(entry[0], entry[1]);
            }
        }
        return rows.map((r) => ({
            accountId: r.id,
            role: (multi ? r.role : 'admin') as AccountRole,
            dingtalkUserId: userByAccount.get(r.id) ?? null,
        }));
    };

    const logDingtalkDmFailure = (scope: string, detail: { stage: 'token' | 'http' | 'network'; status?: number; code?: string }) => {
        const parts = [`stage=${detail.stage}`];
        if (detail.status !== undefined) parts.push(`status=${detail.status}`);
        if (detail.code) parts.push(`code=${detail.code}`);
        console.warn(`[lmc-notifications] DingTalk proactive DM failed (${scope}): ${parts.join(' ')}`);
    };

    let liaisonDecisionBridge:
        | ((actor: { id: string; teamLiaisonEnabled: boolean }, id: string, body: { decision: 'approve_ai' | 'manual_reply' | 'decline'; targetSessionId?: string; message?: string }) => Promise<unknown>)
        | null = null;
    let publishDecisionBridge: ReturnType<typeof registerSpecialistRoutes>['applyPublishReview'] | undefined;
    let specialistDecisionBridge:
        | ((actor: { id: string; role: AccountRole; displayName: string }, runId: string, body: { approvalId: string; decision: 'approve' | 'reject'; note?: string }) => Promise<{ deliveryNote: string | null }>)
        | null = null;

    const decryptSessionAgentState = async (session: {
        accountId: string;
        agentState: string | null;
        dataEncryptionKey: Uint8Array | null;
    }): Promise<Record<string, unknown> | null> => {
        if (!session.agentState) return null;
        try {
            if (session.dataEncryptionKey) {
                const parsed = await db.$transaction((tx) =>
                    lmcAuth.withResourceKey(
                        tx,
                        { accountId: session.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, session.agentState!),
                    ),
                );
                return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
            }
            const trimmed = session.agentState.trim();
            if (!trimmed.startsWith('{')) return null;
            const parsed = JSON.parse(trimmed);
            return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
        } catch {
            return null;
        }
    };

    const sendSessionOwnerRpc = async (
        ownerId: string,
        session: { id: string; accountId: string; dataEncryptionKey: Uint8Array | null },
        method: 'permission' | 'communication',
        payload: Record<string, unknown>,
    ): Promise<void> => {
        const target = await ownerSessionRpcTarget(ownerId, session.id, method);
        const params = session.dataEncryptionKey
            ? await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: session.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => encryptResourceJson(key, payload),
                ),
            )
            : JSON.stringify(payload);
        const raw = await target.timeout(15_000).emitWithAck('rpc-request', {
            method: `${session.id}:${method}`,
            params,
        });
        if (typeof raw === 'string' && raw.length > 0 && session.dataEncryptionKey) {
            const decoded = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: session.accountId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => {
                        try {
                            return decryptResourceJson(key, raw);
                        } catch {
                            return null;
                        }
                    },
                ),
            ) as { error?: unknown } | null;
            if (decoded && typeof decoded === 'object' && typeof decoded.error === 'string' && decoded.error.trim()) {
                throw new AccessError(502, 'session_rpc_error', decoded.error.trim().slice(0, 140));
            }
        }
    };

    const notifyResourceReviewAuthor = async (input: {
        resourceId: string;
        resourceName: string;
        authorAccountId: string;
        decision: 'approve' | 'reject';
        reviewerAccountId: string;
        reviewerDisplayName: string;
        note?: string;
    }): Promise<void> => {
        if (!input.authorAccountId || input.authorAccountId === input.reviewerAccountId) return;
        const approved = input.decision === 'approve';
        const title = approved
            ? `资源已审核通过：${input.resourceName}`
            : `资源已退回仅本人可见：${input.resourceName}`;
        const body = approved
            ? `${input.reviewerDisplayName} 已通过审核，该资源现已向团队公开。`
            : `${input.reviewerDisplayName} 已退回公开申请${input.note ? `（${input.note}）` : ''}，可修改后重新提交。`;
        notificationInboxStore.appendMany([{
            accountId: input.authorAccountId,
            kind: 'resource_hub_review',
            title,
            body,
            statusBadge: approved ? '已公开' : '已退回',
            target: { type: 'resource_hub', id: input.resourceId },
        }]);
        notifyInboxChanged([input.authorAccountId]);
        const dtRuntime = resolveDingtalkRuntime();
        const dtCreds = dtRuntime.botActive ? dtRuntime.credentials : null;
        if (!dtCreds) return;
        const binding = await db.lmcDingtalkBinding.findUnique({
            where: { accountId: input.authorAccountId },
            select: { corpId: true, userId: true, offboardedAt: true },
        }).catch(() => null);
        if (!binding || binding.offboardedAt || binding.corpId !== dtCreds.corpId || !binding.userId) return;
        const targetUrl = `${origin.replace(/\/+$/, '')}/resources?id=${encodeURIComponent(input.resourceId)}`;
        await sendProactiveDmMarkdown(
            {
                fetch: fetch as unknown as FetchLike,
                getAppToken: () => dingtalkClientFor(dtCreds).getAppToken(),
                onFailure: (detail) => logDingtalkDmFailure('resource-hub-review-author', detail),
            },
            {
                robotCode: dtCreds.appKey,
                userId: binding.userId,
                title,
                text: `${body}\n\n[在 Yulor 资源中心查看](${targetUrl})`,
            },
        ).catch(() => false);
    };

    const auditDingtalk: Parameters<typeof registerDingtalkRoutes>[1]['audit'] = async (entry) => {
        await db.lmcAccessAudit.create({ data: { actorId: entry.actorId, targetId: entry.targetId, kind: 'account', action: entry.action, ...(entry.after ? { after: entry.after as Prisma.InputJsonValue } : {}) } });
    };
    const approvalChannel = async (accountId: string, staffId: string) => {
        const [access, binding] = await Promise.all([
            personalBotAccess(accountId),
            db.lmcDingtalkBinding.findUnique({ where: { accountId }, select: { userId: true, corpId: true, offboardedAt: true } }),
        ]);
        if (!access?.enabled || access.approvalPending || !binding?.corpId || binding.offboardedAt || binding.userId !== staffId) return null;
        const company = resolveDingtalkRuntime();
        const companyCreds = access.companyBot && company.botActive ? company.credentials : null;
        const personal = access.personalBot ? personalBotStore.runtime(accountId, true) : null;
        const personalCreds = personal?.botActive ? personal.credentials : null;
        return selectApprovalChannel(binding.corpId, companyCreds ? {
            botScope: 'company', corpId: companyCreds.corpId, robotCode: companyCreds.appKey,
            cardTemplateId: company.botControlCardTemplateId ?? '',
            getAppToken: () => dingtalkClientFor(companyCreds).getAppToken(),
        } : null, personalCreds ? {
            botScope: 'personal', personalOwnerAccountId: accountId,
            corpId: personalCreds.corpId || binding.corpId, robotCode: personalCreds.appKey,
            cardTemplateId: personal?.botControlCardTemplateId ?? '',
            getAppToken: () => personalBotAppTokenFor(personalCreds),
        } : null);
    };
    const dingtalkApprovalCards = createDingtalkApprovalCardManager({
        fetch: fetch as unknown as FetchLike,
        signApproval: signDingtalkApproval,
        resolveDeliveryChannel: approvalChannel,
        resolveCardToken: async (record) => {
            if (record.botScope === 'company') {
                const runtime = resolveDingtalkRuntime();
                if (!runtime.botActive || !runtime.credentials) return null;
                const creds = runtime.credentials;
                return () => dingtalkClientFor(creds).getAppToken();
            }
            const ownerId = record.personalOwnerAccountId;
            if (!ownerId) return null;
            const pCreds = await resolvePersonalBotCredentialsForAccount(ownerId);
            if (!pCreds) return null;
            return () => personalBotAppTokenFor(pCreds);
        },
        verifyActor: async ({ accountId, staffId, corpId, botScope, robotCode }) => {
            const [acct, binding] = await Promise.all([
                db.account.findUnique({
                    where: { id: accountId },
                    select: { id: true, role: true, enabled: true, username: true, firstName: true, lastName: true },
                }),
                db.lmcDingtalkBinding.findUnique({
                    where: { accountId },
                    select: { userId: true, corpId: true, offboardedAt: true },
                }),
            ]);
            if (!acct || !acct.enabled) return null;
            const role = (multiAccountEnabled() ? acct.role : 'admin') as AccountRole;
            if (multiAccountEnabled() && role !== 'admin' && memberPolicyStore.isApprovalPending(acct.id)) return null;
            const botAccess = resolveDingtalkBotAccess(role, memberPolicyStore.getDingtalkBotAccess(acct.id));
            if (botScope === 'company' ? !botAccess.companyBot : !botAccess.personalBot) return null;
            if (!binding || binding.offboardedAt || binding.userId !== staffId) return null;
            if (corpId && binding.corpId !== corpId) return null;
            const runtime = botScope === 'personal' ? personalBotStore.runtime(accountId, true) : resolveDingtalkRuntime();
            if (!runtime.botActive || !runtime.credentials || (robotCode && runtime.credentials.appKey !== robotCode)
                || (runtime.credentials.corpId && runtime.credentials.corpId !== binding.corpId)) return null;
            const fullName = [acct.firstName, acct.lastName]
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .join(' ')
                .trim();
            return {
                accountId: acct.id,
                role,
                displayName: memberPolicyStore.getAdminNote(acct.id)?.trim() || fullName || acct.username?.trim() || acct.id.slice(0, 8),
            };
        },
        executeAction: async ({ record, slot, actor }): Promise<ApprovalCardActionOutcome> => {
            if (record.kind === 'dingtalk_group') {
                if (!multiAccountEnabled()) return { outcome: 'forbidden', statusLine: '请在多账号模式下由主管理员处理' };
                return executeDingtalkGroupApproval({ record, slot, actor }, {
                    audit: auditDingtalk,
                    personalAccess: personalBotAccess,
                    clearBlockedGroup(owner, id) {
                        if (owner === null) dingtalkBot.clearBlockedGroup?.(id);
                        else personalBots.clearBlockedGroup(owner, id);
                    },
                });
            }
            if (record.kind === 'member') {
                if (actor.role !== 'admin') {
                    return { outcome: 'forbidden', statusLine: '仅主管理员可审批新成员' };
                }
                const pendingAccountId = typeof record.meta.pendingAccountId === 'string' ? record.meta.pendingAccountId : '';
                if (!pendingAccountId) return { outcome: 'unavailable', statusLine: '审批目标信息不完整' };
                if (!memberPolicyStore.isApprovalPending(pendingAccountId)) {
                    return { outcome: 'already_resolved', statusLine: '该成员已完成审批处理' };
                }
                try {
                    if (slot.action === 'approve_default') {
                        await accountsService.approveMember(actor.accountId, pendingAccountId, { useDefaultPreset: true });
                        return { outcome: 'resolved', statusLine: `已由 ${actor.displayName} 按默认预设批准加入` };
                    }
                    if (slot.action === 'disable') {
                        const targetRow = await db.account.findUnique({
                            where: { id: pendingAccountId },
                            select: { role: true, accessVersion: true, enabled: true },
                        });
                        if (!targetRow) return { outcome: 'already_resolved', statusLine: '该成员账号已不存在' };
                        if (!targetRow.enabled) return { outcome: 'already_resolved', statusLine: '该成员账号已处于停用状态' };
                        await accountsService.update(actor.accountId, pendingAccountId, {
                            role: targetRow.role as AccountRole,
                            enabled: false,
                            version: targetRow.accessVersion,
                        });
                        return { outcome: 'resolved', statusLine: `已由 ${actor.displayName} 暂不通过并停用该账号` };
                    }
                    return { outcome: 'unavailable', statusLine: '未识别的审批动作' };
                } catch (err) {
                    if (err instanceof AccessError) {
                        if (err.code === 'not_pending' || err.code === 'already_approved' || err.status === 404) {
                            return { outcome: 'already_resolved', statusLine: '该成员已完成处理或已移除' };
                        }
                        if (err.status === 403) return { outcome: 'forbidden', statusLine: err.message };
                        return { outcome: 'retryable_error', statusLine: err.message };
                    }
                    throw err;
                }
            }

            if (record.kind === 'resource_hub') {
                const isHubManager = actor.role === 'admin' || memberPolicyStore.getResourceHubAdmin(actor.accountId);
                const resourceId = typeof record.meta.resourceId === 'string' ? record.meta.resourceId : '';
                if (!resourceId) return { outcome: 'unavailable', statusLine: '资源编号缺失' };
                const expectedEditRevision = typeof record.meta.editRevision === 'string' && record.meta.editRevision.trim()
                    ? record.meta.editRevision.trim()
                    : '';
                if (!expectedEditRevision) {
                    return { outcome: 'already_resolved', statusLine: '该旧版审批卡片缺少版本校验信息，请前往资源中心确认最新版本' };
                }
                const decision = slot.action === 'approve' ? 'approve' : slot.action === 'reject' ? 'reject' : null;
                if (!decision) return { outcome: 'unavailable', statusLine: '未识别的审批动作' };
                try {
                    const existingMeta = nativeResourceHubStore.findRawResourceById(resourceId);
                    const isSelfOwner = existingMeta?.createdBy === actor.accountId;
                    const rejectNote = decision === 'reject'
                        ? (isSelfOwner ? '发布者已通过钉钉卡片选择保持仅本人可见' : '管理员已通过钉钉审批卡片退回为仅本人可见')
                        : undefined;
                    const outcome = nativeResourceHubStore.reviewResource(
                        resourceId,
                        {
                            decision,
                            expectedEditRevision,
                            ...(rejectNote ? { note: rejectNote } : {}),
                        },
                        {
                            accountId: actor.accountId,
                            role: actor.role,
                            isExecutive: actor.role === 'admin' || actor.role === 'executive' || memberPolicyStore.getExecutiveBriefing(actor.accountId),
                            isResourceHubAdmin: isHubManager,
                            displayName: actor.displayName,
                        },
                        Date.now(),
                    );
                    if (outcome.alreadyDecided) {
                        return { outcome: 'already_resolved', statusLine: '该资源已完成确认处理' };
                    }
                    const actedByOwner = outcome.resource.createdBy === actor.accountId;
                    if (!actedByOwner) {
                        void notifyResourceReviewAuthor({
                            resourceId: outcome.resource.id,
                            resourceName: outcome.resource.name,
                            authorAccountId: outcome.resource.createdBy,
                            decision,
                            reviewerAccountId: actor.accountId,
                            reviewerDisplayName: actor.displayName,
                            note: rejectNote,
                        }).catch(() => {});
                    }
                    if (decision === 'approve' && outcome.resource.topicIds.length > 0) {
                        void (async () => {
                            const activeAccts = await db.account.findMany({
                                where: { enabled: true },
                                select: { id: true, role: true },
                                take: 500,
                            });
                            const candidateMembers = activeAccts.map((a) => {
                                const r = (multiAccountEnabled() ? a.role : 'admin') as AccountRole;
                                return {
                                    id: a.id,
                                    role: r,
                                    isExecutive: r === 'admin' || r === 'executive' || memberPolicyStore.getExecutiveBriefing(a.id),
                                    isResourceHubAdmin: r === 'admin' || memberPolicyStore.getResourceHubAdmin(a.id),
                                };
                            });
                            for (const tid of outcome.resource.topicIds) {
                                const notifyInfo = nativeResourceHubStore.listTopicSubscribersForResource(
                                    tid,
                                    outcome.resource.id,
                                    candidateMembers,
                                    outcome.resource.createdBy,
                                );
                                if (notifyInfo && notifyInfo.subscriberAccountIds.length > 0) {
                                    notificationInboxStore.appendMany(
                                        notifyInfo.subscriberAccountIds.map((accountId) => ({
                                            accountId,
                                            kind: 'resource_hub_topic' as const,
                                            title: `专题更新：${notifyInfo.topicName}`,
                                            body: `${outcome.resource.createdByName} 发布了「${notifyInfo.resourceName}」`,
                                            statusBadge: '新内容',
                                            target: { type: 'resource_hub' as const, id: outcome.resource.id },
                                        })),
                                    );
                                    notifyInboxChanged(notifyInfo.subscriberAccountIds);
                                }
                            }
                        })().catch(() => {});
                    }
                    return {
                        outcome: 'resolved',
                        statusLine: actedByOwner
                            ? (decision === 'approve' ? '已确认公开，团队成员现在可在资源中心查看' : '已确认保持仅本人可见')
                            : (decision === 'approve'
                                ? `已由 ${actor.displayName} 审批通过并向全员公开`
                                : `已由 ${actor.displayName} 退回为仅本人可见`),
                    };
                } catch (err) {
                    if (err instanceof AccessError) {
                        if (err.status === 404) return { outcome: 'unavailable', statusLine: '该资源已不存在或已被删除' };
                        if (err.status === 409) return { outcome: 'already_resolved', statusLine: '该资源内容在送审后已更新，旧审批卡片已失效，请审批最新卡片' };
                        if (err.status === 403) return { outcome: 'forbidden', statusLine: err.message };
                        return { outcome: 'retryable_error', statusLine: err.message };
                    }
                    throw err;
                }
            }

            if (record.kind === 'marketplace') {
                if (actor.role !== 'admin' && actor.role !== 'co_admin') {
                    return { outcome: 'forbidden', statusLine: '仅管理员或协管员可审核能力市场提交' };
                }
                const sharedItemId = typeof record.meta.sharedItemId === 'string' ? record.meta.sharedItemId : '';
                if (!sharedItemId) return { outcome: 'unavailable', statusLine: '能力条目编号缺失' };
                const before = marketplaceStore.getCommunityItemSummary(sharedItemId);
                if (!before) return { outcome: 'unavailable', statusLine: '该能力条目已不存在' };
                if (before.status !== 'pending_review') {
                    return { outcome: 'already_resolved', statusLine: '该能力审核已处理完成' };
                }
                const action = slot.action === 'approve' ? 'approve' : slot.action === 'reject' ? 'reject' : null;
                if (!action) return { outcome: 'unavailable', statusLine: '未识别的审核动作' };
                const reason = action === 'reject' ? '管理员已通过钉钉审批卡片退回，请修改后重新提交' : undefined;
                try {
                    const result = marketplaceStore.reviewCommunityItem(actor.accountId, sharedItemId, action, reason, actor.role);
                    if (multiAccountEnabled()) {
                        void db.lmcAccessAudit.create({
                            data: {
                                actorId: actor.accountId,
                                targetId: result.item.authorAccountId,
                                kind: 'account',
                                action: `marketplace.community.${action}`,
                                after: { sharedItemId, status: result.item.status, channel: 'dingtalk_card' } as unknown as Prisma.InputJsonValue,
                            },
                        }).catch(() => {});
                        notifyAccountAccessChanged([actor.accountId, result.item.authorAccountId]);
                    }
                    void notifyMarketplaceReviewOutcome(createUnifiedNotifierDeps(), {
                        actorAccountId: actor.accountId,
                        authorAccountId: result.item.authorAccountId,
                        itemId: sharedItemId,
                        itemName: before.name,
                        kind: before.kind,
                        action,
                        reason: reason ?? null,
                    }).catch(() => {});
                    return {
                        outcome: 'resolved',
                        statusLine: action === 'approve'
                            ? `已由 ${actor.displayName} 审核通过并发布`
                            : `已由 ${actor.displayName} 退回修改`,
                    };
                } catch (err) {
                    if (err instanceof AccessError) {
                        if (err.status === 404 || err.status === 409) {
                            return { outcome: 'already_resolved', statusLine: err.message };
                        }
                        if (err.status === 403) return { outcome: 'forbidden', statusLine: err.message };
                        return { outcome: 'retryable_error', statusLine: err.message };
                    }
                    throw err;
                }
            }

            if (record.kind === 'mission') {
                if (record.accountId !== actor.accountId) {
                    return { outcome: 'forbidden', statusLine: '仅任务所属人可审批该自主任务' };
                }
                const missionId = typeof record.meta.missionId === 'string' ? record.meta.missionId : '';
                const approvalId = typeof record.meta.approvalId === 'string' ? record.meta.approvalId : '';
                if (!missionId || !approvalId) return { outcome: 'unavailable', statusLine: '审批单号缺失' };
                try {
                    if (slot.action === 'approve') {
                        missionStore.approvePending(actor.accountId, missionId, actor.accountId, { approvalId });
                        return { outcome: 'resolved', statusLine: '已批准放行，自主任务继续推进' };
                    }
                    if (slot.action === 'reject') {
                        missionStore.rejectPending(actor.accountId, missionId, actor.accountId, {
                            approvalId,
                            note: '已通过钉钉审批卡片拒绝',
                        });
                        return { outcome: 'resolved', statusLine: '已拒绝并暂停该自主任务' };
                    }
                    return { outcome: 'unavailable', statusLine: '未识别的审批动作' };
                } catch (err) {
                    if (err instanceof AccessError) {
                        if (err.status === 404 || err.status === 409) {
                            return { outcome: 'already_resolved', statusLine: '该红灯审批已处理或任务状态已变更' };
                        }
                        if (err.status === 403) return { outcome: 'forbidden', statusLine: err.message };
                        return { outcome: 'retryable_error', statusLine: err.message };
                    }
                    throw err;
                }
            }

            if (record.kind === 'liaison') {
                if (record.accountId !== actor.accountId) {
                    return { outcome: 'forbidden', statusLine: '仅被请求人本人可处理该协同请求' };
                }
                const requestId = typeof record.meta.requestId === 'string' ? record.meta.requestId : '';
                if (!requestId || !liaisonDecisionBridge) {
                    return { outcome: 'unavailable', statusLine: '协同审批服务暂不可用' };
                }
                const decision = slot.action === 'approve_ai' ? 'approve_ai' : slot.action === 'decline' ? 'decline' : null;
                if (!decision) return { outcome: 'unavailable', statusLine: '未识别的协同动作' };
                const teamLiaisonEnabled = resolveTeamLiaisonEnabled(actor.role, memberPolicyStore.getTeamLiaisonPolicy(actor.accountId));
                try {
                    await liaisonDecisionBridge({ id: actor.accountId, teamLiaisonEnabled }, requestId, { decision });
                    return {
                        outcome: 'resolved',
                        statusLine: decision === 'approve_ai'
                            ? '已批准由你的在线开放会话 AI 应答'
                            : '已婉拒该协同请求',
                    };
                } catch (err) {
                    if (err instanceof AccessError) {
                        if (err.code === 'target_session_unavailable') {
                            return { outcome: 'retryable_error', statusLine: err.message };
                        }
                        if (err.status === 403) return { outcome: 'forbidden', statusLine: err.message };
                        if (err.status === 404 || err.status === 409) {
                            return { outcome: 'already_resolved', statusLine: '该协同请求已处理或已过期' };
                        }
                        return { outcome: 'retryable_error', statusLine: err.message };
                    }
                    throw err;
                }
            }

            if (record.kind === 'specialist_publish') {
                const { specialistId, updatedAt } = record.meta;
                if (!publishDecisionBridge || typeof specialistId !== 'string' || typeof updatedAt !== 'number'
                    || record.targetKey !== 'specialist_publish:' + specialistId + ':rev:' + updatedAt
                    || (slot.action !== 'approve' && slot.action !== 'reject')) return { outcome: 'unavailable', statusLine: '申请已失效' };
                try {
                    await publishDecisionBridge({ id: actor.accountId, role: actor.role, displayName: actor.displayName },
                        specialistId, { decision: slot.action, expectedUpdatedAt: updatedAt });
                    return { outcome: 'resolved', statusLine: actor.displayName + (slot.action === 'approve' ? ' 已批准公开' : ' 已退回申请') };
                } catch (error) {
                    if (error instanceof AccessError && error.status === 403) return { outcome: 'forbidden', statusLine: '当前无审批权限' };
                    if (error instanceof AccessError && [404, 409].includes(error.status))
                        return { outcome: 'already_resolved', statusLine: '申请已变更，请核对最新状态' };
                    throw error;
                }
            }
            if (record.kind === 'specialist') {
                const runId = typeof record.meta.runId === 'string' ? record.meta.runId : '';
                const approvalId = typeof record.meta.approvalId === 'string' ? record.meta.approvalId : '';
                if (!runId || !approvalId || !specialistDecisionBridge) {
                    return { outcome: 'unavailable', statusLine: '专员审批服务暂不可用' };
                }
                const decision = slot.action === 'approve' ? 'approve' : slot.action === 'reject' ? 'reject' : null;
                if (!decision) return { outcome: 'unavailable', statusLine: '未识别的审批动作' };
                const live = specialistStore.getRun(runId);
                if (live?.dingtalkGroupReplyTarget || record.meta.groupAuthorization !== undefined) {
                    if (!live?.triggeredByAccountId || !live.dingtalkGroupReplyTarget || !record.meta.groupAuthorization
                        || groupAuthorization(live) !== record.meta.groupAuthorization
                        || !(await specialistRunner.loadAccount(live.triggeredByAccountId, live.dingtalkGroupReplyTarget))?.enabled)
                        return { outcome: 'unavailable', statusLine: '群授权、任务状态或实名绑定已变更，请前往网页核对' };
                }
                try {
                    const res = await specialistDecisionBridge(
                        { id: actor.accountId, role: actor.role, displayName: actor.displayName },
                        runId,
                        {
                            approvalId,
                            decision,
                            ...(decision === 'reject' ? { note: '已通过钉钉审批卡片拒绝' } : {}),
                        },
                    );
                    const suffix = res.deliveryNote ? `（${res.deliveryNote}）` : '';
                    return {
                        outcome: 'resolved',
                        statusLine: decision === 'approve'
                            ? `已由 ${actor.displayName} 批准继续执行${suffix}`
                            : `已由 ${actor.displayName} 拒绝并中止`,
                    };
                } catch (err) {
                    if (err instanceof AccessError) {
                        if (err.status === 403) return { outcome: 'forbidden', statusLine: err.message };
                        if (err.status === 404 || err.status === 409) {
                            return { outcome: 'already_resolved', statusLine: '该专员审批已处理或已结束' };
                        }
                        return { outcome: 'retryable_error', statusLine: err.message };
                    }
                    throw err;
                }
            }

            if (record.kind === 'session_permission' || record.kind === 'session_question') {
                if (record.accountId !== actor.accountId) {
                    return { outcome: 'forbidden', statusLine: '仅会话所属人可处理该会话审批' };
                }
                const sessionId = typeof record.meta.sessionId === 'string' ? record.meta.sessionId : '';
                const requestId = typeof record.meta.requestId === 'string' ? record.meta.requestId : '';
                if (!sessionId || !requestId) return { outcome: 'unavailable', statusLine: '会话审批标识缺失' };
                const session = await db.session.findFirst({
                    where: { id: sessionId },
                    select: { id: true, tag: true, accountId: true, agentState: true, dataEncryptionKey: true },
                });
                if (!session || (session.accountId !== actor.accountId && !specialistToolApprover(session, actor.accountId,
                    actor.role, record.kind === 'session_question' ? 'question' : 'permission'))) {
                    return { outcome: 'unavailable', statusLine: '目标会话已结束或无权处理' };
                }

                const agentState = await decryptSessionAgentState(session);
                if (record.kind === 'session_permission') {
                    const reqs = agentState?.requests as Record<string, unknown> | undefined;
                    const done = agentState?.completedRequests as Record<string, unknown> | undefined;
                    if (!reqs || !Object.prototype.hasOwnProperty.call(reqs, requestId) || (done && Object.prototype.hasOwnProperty.call(done, requestId))) {
                        return { outcome: 'already_resolved', statusLine: '该权限请求已在其他端处理或已结束' };
                    }
                    const toolName = typeof record.meta.toolName === 'string' ? record.meta.toolName : '';
                    let rpcPayload: Record<string, unknown>;
                    let statusLine: string;
                    if (slot.action === 'deny') {
                        rpcPayload = { id: requestId, approved: false, decision: 'denied' };
                        statusLine = '已拒绝该工具调用';
                    } else if (slot.action === 'approve_session' && session.accountId === actor.accountId) {
                        if (toolName === 'Bash') {
                            const reqEntry = reqs[requestId] as { arguments?: { command?: unknown } } | undefined;
                            const rawCmd = typeof reqEntry?.arguments?.command === 'string' ? reqEntry.arguments.command : '';
                            if (rawCmd.trim() && !/[\r\n]/.test(rawCmd)) {
                                rpcPayload = {
                                    id: requestId,
                                    approved: true,
                                    decision: 'approved_for_session',
                                    allowTools: [`Bash(${rawCmd})`],
                                };
                                statusLine = '已批准并在本会话允许此命令';
                            } else {
                                rpcPayload = { id: requestId, approved: true, decision: 'approved' };
                                statusLine = rawCmd.trim()
                                    ? '已批准本次操作（多行命令仅放行本次）'
                                    : '已批准本次操作（未读取到具体命令，仅放行本次）';
                            }
                        } else {
                            rpcPayload = {
                                id: requestId,
                                approved: true,
                                decision: 'approved_for_session',
                                ...(toolName && toolName !== 'ExitPlanMode' ? { allowTools: [toolName] } : {}),
                            };
                            statusLine = '已批准并在本会话允许同类操作';
                        }
                    } else {
                        rpcPayload = { id: requestId, approved: true, decision: 'approved' };
                        statusLine = '已批准本次操作';
                    }
                    try {
                        await sendSessionOwnerRpc(session.accountId, session, 'permission', rpcPayload);
                        return { outcome: 'resolved', statusLine };
                    } catch (err) {
                        const msg = err instanceof AccessError ? err.message : '会话响应超时，请稍后重试或前往网页端处理';
                        return { outcome: 'retryable_error', statusLine: msg };
                    }
                }

                // session_question
                const qMode = record.meta.questionMode === 'communication' ? 'communication' : 'permission';
                if (qMode === 'communication') {
                    const comms = agentState?.communications as Record<string, unknown> | undefined;
                    const doneComms = agentState?.completedCommunications as Record<string, unknown> | undefined;
                    if (!comms || !Object.prototype.hasOwnProperty.call(comms, requestId) || (doneComms && Object.prototype.hasOwnProperty.call(doneComms, requestId))) {
                        return { outcome: 'already_resolved', statusLine: '该提问已在其他端处理或已结束' };
                    }
                    const commKind = typeof record.meta.communicationKind === 'string' ? record.meta.communicationKind : 'form';
                    const questionId = typeof record.meta.questionId === 'string' ? record.meta.questionId : 'question-0';
                    const answerText = slot.payload?.answer ?? slot.label;
                    const rpcPayload: Record<string, unknown> = slot.action === 'decline'
                        ? { id: requestId, kind: commKind, status: 'cancelled' }
                        : { id: requestId, kind: commKind, status: 'answered', answers: { [questionId]: { options: [answerText] } } };
                    try {
                        await sendSessionOwnerRpc(session.accountId, session, 'communication', rpcPayload);
                        return {
                            outcome: 'resolved',
                            statusLine: slot.action === 'decline' ? '已取消该提问' : `已选择：${answerText}`,
                        };
                    } catch (err) {
                        const msg = err instanceof AccessError ? err.message : '会话响应超时，请稍后重试或前往网页端处理';
                        return { outcome: 'retryable_error', statusLine: msg };
                    }
                }

                const reqs = agentState?.requests as Record<string, unknown> | undefined;
                const done = agentState?.completedRequests as Record<string, unknown> | undefined;
                if (!reqs || !Object.prototype.hasOwnProperty.call(reqs, requestId) || (done && Object.prototype.hasOwnProperty.call(done, requestId))) {
                    return { outcome: 'already_resolved', statusLine: '该提问已在其他端处理或已结束' };
                }
                if ((reqs[requestId] as { tool?: string } | null)?.tool !== 'AskUserQuestion') {
                    return { outcome: 'unavailable', statusLine: '原提问已失效' };
                }
                const questionKey = typeof record.meta.questionKey === 'string' ? record.meta.questionKey : '';
                const answerText = slot.payload?.answer ?? slot.label;
                const rpcPayload: Record<string, unknown> = slot.action === 'decline'
                    ? { id: requestId, approved: false, decision: 'denied', reason: 'User declined via DingTalk card' }
                    : { id: requestId, approved: true, decision: 'approved', updatedInput: { answers: { [questionKey]: answerText } } };
                try {
                    await sendSessionOwnerRpc(session.accountId, session, 'permission', rpcPayload);
                    return {
                        outcome: 'resolved',
                        statusLine: slot.action === 'decline' ? '已拒绝回答该提问' : `已选择：${answerText}`,
                    };
                } catch (err) {
                    const msg = err instanceof AccessError ? err.message : '会话响应超时，请稍后重试或前往网页端处理';
                    return { outcome: 'retryable_error', statusLine: msg };
                }
            }

            return { outcome: 'unavailable', statusLine: '暂不支持的审批卡片类型' };
        },
        log: (message) => console.warn(message),
    });

    const sessionAgentStateObserver = ({ userId, sessionId, agentState }: { userId: string; sessionId: string; agentState: string | null }) => {
        if (!dingtalkApprovalCards.hasUnresolvedForSession(sessionId)) return;
        void (async () => {
            const row = await db.session.findFirst({
                where: { id: sessionId, accountId: userId },
                select: { accountId: true, dataEncryptionKey: true },
            }).catch(() => null);
            if (!row) return;
            const decoded = await decryptSessionAgentState({
                accountId: row.accountId,
                agentState,
                dataEncryptionKey: row.dataEncryptionKey,
            });
            // Fail safe: if encrypted state failed to decrypt, do not close live cards.
            if (agentState !== null && !decoded) return;
            await dingtalkApprovalCards.reconcileSessionAgentState(sessionId, decoded);
        })().catch(() => {});
    };
    setSessionAgentStateObserver(sessionAgentStateObserver);
    app.addHook('onClose', async () => {
        setSessionAgentStateObserver(null, sessionAgentStateObserver);
    });

    const createUnifiedNotifierDeps = (): UnifiedNotifierDeps => {
        const runtime = resolveDingtalkRuntime();
        const dtCredentials = runtime.botActive && runtime.credentials ? runtime.credentials : null;
        return {
            origin,
            deliverWebPush: (accountId, message) => deliverWebPush(prismaWebPushRepo, accountId, message),
            notifyRealtime: (accountIds) => notifyAccountAccessChanged(accountIds),
            recordInbox: (inputs, nowMs) => { notificationInboxStore.appendMany(inputs, nowMs); },
            notifyInboxRealtime: (accountIds) => notifyInboxChanged(accountIds),
            isUserActive,
            log: (message) => console.warn(`[lmc-notifications] ${message}`),
            loadRecipient: async (accountId) => {
                const acct = await db.account.findUnique({
                    where: { id: accountId },
                    select: { id: true, role: true, enabled: true },
                });
                if (!acct || !acct.enabled) return null;
                if (multiAccountEnabled() && acct.role !== 'admin' && memberPolicyStore.isApprovalPending(acct.id)) {
                    return null;
                }
                const list = await hydrateNotificationRecipients([acct], dtCredentials?.corpId ?? null);
                return list[0] ?? null;
            },
            listAdmins: async () => {
                const rows = multiAccountEnabled()
                    ? await db.account.findMany({ where: { enabled: true, role: 'admin' }, select: { id: true, role: true }, take: 50 })
                    : await db.account.findMany({ where: { enabled: true }, select: { id: true, role: true }, take: 10 });
                return hydrateNotificationRecipients(rows, dtCredentials?.corpId ?? null);
            },
            listManagers: async () => {
                const rows = multiAccountEnabled()
                    ? (await db.account.findMany({
                        where: { enabled: true, role: { in: ['admin', 'co_admin'] } },
                        select: { id: true, role: true },
                        take: 50,
                    })).filter((r) => r.role === 'admin' || !memberPolicyStore.isApprovalPending(r.id))
                    : await db.account.findMany({ where: { enabled: true }, select: { id: true, role: true }, take: 10 });
                return hydrateNotificationRecipients(rows, dtCredentials?.corpId ?? null);
            },
            deliverDingtalkApprovalCard: async ({ accountId, userId, descriptor }) => {
                if (descriptor.kind === 'specialist' && typeof descriptor.meta.runId === 'string') {
                    const run = specialistStore.getRun(descriptor.meta.runId);
                    if (run?.dingtalkGroupReplyTarget) {
                        const named = namedGroupApproval(descriptor, run);
                        if (!named) return false;
                        descriptor = named;
                    }
                }
                return dingtalkApprovalCards.deliverCard({ accountId, staffId: userId, descriptor });
            },
            resolveSessionApprovalCard: async ({ userId, sessionId, kind, title, body, data, sessionUrl }) => {
                const session = await db.session.findFirst({
                    where: { id: sessionId },
                    select: { id: true, tag: true, accountId: true, agentState: true, dataEncryptionKey: true },
                });
                if (!session) return null;
                if (session.accountId !== userId) {
                    const actor = await db.account.findUnique({ where: { id: userId }, select: { enabled: true, role: true } });
                    if (!actor?.enabled || !specialistToolApprover(session, userId, actor.role, kind)) return null;
                }
                const agentState = await decryptSessionAgentState(session);
                return buildSessionApprovalCardDescriptor({
                    sessionId,
                    kind,
                    sessionTitle: title,
                    summaryBody: body,
                    sessionUrl,
                    data,
                    agentState,
                });
            },
            deliverDingtalkDm: async (input) => {
                const credentials = dtCredentials ?? (input.accountId && await resolvePersonalBotCredentialsForAccount(input.accountId));
                if (!credentials) return false;
                const getAppToken = () => dtCredentials ? dingtalkClientFor(dtCredentials).getAppToken()
                    : personalBotAppTokenFor(credentials);
                if (input.attachments?.length) {
                    const guardedFetch: FetchLike = async (url, init) => {
                        if (!input.accountId || !await input.recipientCurrent?.()) throw new Error('Recipient unavailable');
                        const live = resolveDingtalkRuntime();
                        const current = dtCredentials ? (live.botActive && live.credentials)
                            : await resolvePersonalBotCredentialsForAccount(input.accountId);
                        if (!current || current.appKey !== credentials.appKey || current.corpId !== credentials.corpId) {
                            throw new Error('Bot unavailable');
                        }
                        return (fetch as unknown as FetchLike)(url, init);
                    };
                    return deliverRichReceipt({ origin, fetch: guardedFetch, getAppToken, log: message => console.warn(message) },
                        { isGroup: false, senderStaffId: input.userId, conversationId: '', robotCode: credentials.appKey },
                        input.title, input.text, input.attachments);
                }
                return sendProactiveDmMarkdown({
                    fetch: fetch as unknown as FetchLike, getAppToken,
                    onFailure: detail => logDingtalkDmFailure(dtCredentials ? 'company-bot' : 'personal-bot', detail),
                }, { robotCode: credentials.appKey, userId: input.userId, title: input.title, text: input.text });
            },
        };
    };

    const notifyAdminsOfPendingMember = async (
        source: 'dingtalk' | 'oidc' = 'dingtalk',
        pendingAccountId?: string,
    ): Promise<void> => {
        try {
            const displayName = pendingAccountId ? (memberPolicyStore.getAdminNote(pendingAccountId)?.trim() || null) : null;
            const department = pendingAccountId
                ? ((await resolveAccountDepartments([pendingAccountId]).catch(() => null))?.get(pendingAccountId)?.topDeptName ?? null)
                : null;
            await notifyPendingMemberApproval(createUnifiedNotifierDeps(), {
                source,
                pendingAccountId: pendingAccountId ?? null,
                displayName,
                department,
            });
        } catch {
            // Notification only; the pending account itself is already safely gated.
        }
    };

    const allowIncident = incidentGate();
    const scheduledIncident = scheduledIncidentGate();
    const deliveredDm = new Map<string, number>();
    const sessionDingtalkNotifier: SessionDingtalkNotifier = async (input) => {
        const { sessionId, userId, kind } = input;
        if (getActiveBotTurnChannel(sessionId) === 'dingtalk_group') return kind === 'done' ? { reason: 'dingtalk_origin_skipped' } : undefined;
        const session = await db.session.findFirst({
            where: { id: sessionId, accountId: userId }, select: { id: true, accountId: true, tag: true, metadata: true },
        });
        if (!session || /^(?:specialist-worker|closed-worker|worker|routine|mission):/.test(session.tag)) return;
        const runId = session.tag.startsWith('specialist:') ? session.tag.slice('specialist:'.length) : null;
        const run = runId ? specialistStore.getRun(runId) : null;
        if (runId && (!run || run.sessionId !== sessionId || run.status !== 'running')) return;
        const deps = createUnifiedNotifierDeps();
        const reader = await dingtalkBotBackend.openSessionReader(userId, sessionId);
        try {
            const route = consoleNotificationRoute(session.tag, reader.decrypt(session.metadata), kind, hasDmOrigin(sessionId));
            if (route === 'silent') return kind === 'done' ? { reason: 'dingtalk_origin_skipped' } : undefined;
            if (route === 'session-event' && kind === 'done' && getActiveBotTurnChannel(sessionId) === 'dingtalk_dm') {
                return { reason: 'dingtalk_origin_skipped' };
            }
            if (route === 'session-event') return notifySessionEventDingtalk(deps, input);
            if (route === 'approvers') {
                if (!run || kind === 'done') return;
                const spec = specialistStore.getSpecialist(run.specialistId);
                if (!spec || !spec.enabled || spec.serviceAccountId !== userId) return;
                const approvers = await db.account.findMany({
                    where: { enabled: true, OR: [{ role: 'admin' }, { id: { in: [spec.ownerAccountId, ...spec.approverAccountIds] } }] },
                    select: { id: true, role: true },
                });
                return Promise.all(approvers.filter(a => specialistToolApprover(session, a.id, a.role, kind))
                    .map(a => notifySessionEventDingtalk(deps, { ...input, userId: a.id })));
            }
            const rows = await db.sessionMessage.findMany({
                where: { sessionId }, orderBy: { seq: 'desc' }, take: 250, select: { seq: true, localId: true, content: true },
            });
            const records = rows.map(row => {
                const cipher = (row.content as { c?: string })?.c;
                return { seq: row.seq, localId: row.localId, record: cipher ? reader.decrypt(cipher) : null };
            });
            const reply = lastConsoleReply(records);
            if (runId && rows.length) {
                await settleTurn(sessionId, userId, runId, reply?.summary ?? '', rows[0].seq);
                return { reason: 'dingtalk_origin_skipped' };
            }
            if (!reply) return { reason: 'dingtalk_origin_skipped' };
            if (!reply.wake || !hasDmOrigin(sessionId) || (deliveredDm.get(sessionId) ?? -1) >= reply.seq) return { reason: 'dingtalk_origin_skipped' };
            const runs = specialistStore.listRunsForSourceSession(sessionId);
            if (runs.some(r => ['queued', 'running', 'needs_approval'].includes(r.status))) return { reason: 'dingtalk_origin_skipped' };
            const wakeKeys = new Set<string>();
            for (const row of records) {
                if (row.seq <= (deliveredDm.get(sessionId) ?? -1)) break;
                if ((row.record as { role?: string } | null)?.role !== 'user') continue;
                if (!row.localId?.startsWith('specialist-receipt:')) break;
                wakeKeys.add(row.localId);
            }
            const sources = completedDmSources(userId, sessionId, runs, id => specialistStore.getSpecialist(id), Date.now(), wakeKeys);
            const receipt = consoleDmReceipt(reply.summary, origin, userId, sessionId, sources, wakeKeys);
            deliveredDm.set(sessionId, reply.seq);
            if (deliveredDm.size > 2000) deliveredDm.delete(deliveredDm.keys().next().value!);
            const sent = await notifyConsoleDm(deps, userId, '任务结果', receipt.text, receipt.attachments);
            if (!sent && deliveredDm.get(sessionId) === reply.seq) deliveredDm.delete(sessionId);
            return { sent };
        } finally { reader.close(); }
    };
    setSessionDingtalkNotifier(sessionDingtalkNotifier);
    app.addHook('onClose', async () => {
        setSessionDingtalkNotifier(null, sessionDingtalkNotifier);
    });

    registerNotificationRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccountRole: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return { id: acct.id, role: multiAccountEnabled() ? acct.role : 'admin', enabled: acct.enabled };
        },
        resolveDingtalkStatus: async (accountId: string) => {
            const runtime = resolveDingtalkRuntime();
            const dtCredentials = runtime.botActive && runtime.credentials ? runtime.credentials : null;
            const effectiveCreds = dtCredentials ?? await resolvePersonalBotCredentialsForAccount(accountId);
            const binding = await db.lmcDingtalkBinding.findUnique({
                where: { accountId },
                select: { corpId: true, userId: true, offboardedAt: true },
            });
            const validBinding = Boolean(
                binding
                && !binding.offboardedAt
                && binding.userId
                && (!effectiveCreds?.corpId || binding.corpId === effectiveCreds.corpId),
            );
            return {
                botActive: Boolean(effectiveCreds),
                bound: validBinding,
                userId: validBinding ? binding!.userId : null,
            };
        },
        sendDingtalkTestDm: async (input) => {
            const runtime = resolveDingtalkRuntime();
            const dtCredentials = runtime.botActive && runtime.credentials ? runtime.credentials : null;
            if (dtCredentials) {
                return sendProactiveDmMarkdown(
                    {
                        fetch: fetch as unknown as FetchLike,
                        getAppToken: () => dingtalkClientFor(dtCredentials).getAppToken(),
                        onFailure: (detail) => logDingtalkDmFailure('test-company-bot', detail),
                    },
                    {
                        robotCode: dtCredentials.appKey,
                        userId: input.userId,
                        title: input.title,
                        text: input.text,
                    },
                );
            }
            if (!input.accountId) return false;
            const personalCreds = await resolvePersonalBotCredentialsForAccount(input.accountId);
            if (!personalCreds) return false;
            return sendProactiveDmMarkdown(
                {
                    fetch: fetch as unknown as FetchLike,
                    getAppToken: () => personalBotAppTokenFor(personalCreds),
                    onFailure: (detail) => logDingtalkDmFailure('test-personal-bot', detail),
                },
                {
                    robotCode: personalCreds.appKey,
                    userId: input.userId,
                    title: input.title,
                    text: input.text,
                },
            );
        },
    });
    const accessDeps = { enabled: multiAccountEnabled, origin, verifyToken: (token: string) => lmcAuth.verifyToken(token) };
    // Evaluated per request; `dingtalk` and `oidc` are created further down in this function.
    registerAccountRoutes(app, {
        ...accessDeps,
        accounts: accountsService,
        onMemberApprovalSettled: ({ actorId, targetAccountId, action }) => {
            void dingtalkApprovalCards.markTargetResolved(
                `member:${targetAccountId}`,
                action === 'approved' ? '已在网页端批准加入' : '已在网页端停用该账号',
                actorId,
            ).catch(() => {});
        },
        extraCapabilities: (): Record<string, true> => ({
            ...(dingtalk.active() ? { dingtalkLogin: true as const } : {}),
            ...(multiAccountEnabled() && dingtalk.active() && resolveDingtalkRuntime().botActive ? { dingtalkForward: true as const } : {}),
            ...(multiAccountEnabled() ? { teamLiaison: true as const } : {}),
            ...(isResourceHubConfigured() || isNativeResourceHubEnabled() ? { resourceHub: true as const } : {}),
            ...(isNativeResourceHubEnabled() ? { nativeResourceHub: true as const } : {}),
            ...(isComposerPredictLlmConfigured() ? { composerPredictionLlm: true as const } : {}),
            ...(oidc.active() ? { oidcLogin: true as const } : {}),
        }),
    });
    registerResourceRoutes(app, { ...accessDeps, resources: resourcesService });
    registerCommandRoutes(app, accessDeps);
    registerDeviceRunRoutes(app, accessDeps);
    const decryptMachineLabel = async (ownerId: string, keyBytes: Uint8Array | null, rawMeta: string) => {
        if (!keyBytes) return { displayName: '', host: '' };
        try {
            const meta = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: ownerId, ownerKey: keyBytes, keyMode: 'sealed' },
                    (key) => decryptResourceJson(key, rawMeta),
                ),
            ) as Record<string, unknown> | null;
            return {
                displayName: typeof meta?.displayName === 'string' ? meta.displayName.trim() : '',
                host: typeof meta?.host === 'string' ? meta.host.trim() : '',
            };
        } catch {
            return { displayName: '', host: '' };
        }
    };
    registerClusterRoutes(app, {
        ...accessDeps,
        onHealth: createClusterHealthAlerts(
            async () => (await createUnifiedNotifierDeps().listAdmins?.() ?? []).filter(a => a.role === 'admin').map(a => a.accountId),
            (id, text) => notifyConsoleDm(createUnifiedNotifierDeps(), id, '运行环境提醒', text),
            async machineId => {
                const machine = await db.machine.findUnique({
                    where: { id: machineId }, select: { accountId: true, metadata: true, dataEncryptionKey: true },
                });
                if (!machine) return undefined;
                const label = await decryptMachineLabel(machine.accountId, machine.dataEncryptionKey, machine.metadata);
                return label.displayName && label.displayName !== label.host ? label.displayName : undefined;
            },
        ),
    });
    registerBrowserCookieRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return {
                id: acct.id,
                role: multiAccountEnabled() ? acct.role : 'admin',
                enabled: acct.enabled,
            };
        },
    });
    registerMissionRoutes(app, {
        origin,
        listSourceRuns: sessionId => specialistStore.listRunsForSourceSession(sessionId),
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return {
                id: acct.id,
                role: multiAccountEnabled() ? acct.role : 'admin',
                enabled: acct.enabled,
            };
        },
        verifySessionOwnership: async (accountId: string, sessionId: string) => {
            const row = await db.session.findFirst({ where: { id: sessionId, accountId }, select: { id: true } });
            return Boolean(row);
        },
        resolveSessionBinding: async (accountId: string, sessionId: string) => {
            const row = await db.session.findFirst({
                where: { id: sessionId, accountId },
                select: { id: true, metadata: true, dataEncryptionKey: true },
            });
            if (!row) return null;
            let meta: Record<string, unknown> | null = null;
            let metadataUnreadable = false;
            try {
                if (row.dataEncryptionKey) {
                    meta = await db.$transaction((tx) =>
                        lmcAuth.withResourceKey(
                            tx,
                            { accountId, ownerKey: row.dataEncryptionKey!, keyMode: 'sealed' },
                            (key) => decryptResourceJson(key, row.metadata),
                        ),
                    ) as Record<string, unknown> | null;
                    if (!meta || typeof meta !== 'object') metadataUnreadable = true;
                } else if (typeof row.metadata === 'string' && row.metadata.trim()) {
                    if (row.metadata.trim().startsWith('{')) {
                        meta = JSON.parse(row.metadata) as Record<string, unknown>;
                    } else {
                        metadataUnreadable = true;
                    }
                }
            } catch {
                meta = null;
                metadataUnreadable = true;
            }
            if (metadataUnreadable) {
                return { sessionId: row.id, metadataUnreadable: true };
            }
            const rawFlavor = typeof meta?.flavor === 'string' ? meta.flavor.trim().toLowerCase() : '';
            const engine: 'claude' | 'codex' | 'agy' | undefined =
                rawFlavor === 'agy' || rawFlavor === 'antigravity' || rawFlavor === 'gemini'
                    ? 'agy'
                    : rawFlavor === 'claude' || rawFlavor === 'claude-code'
                        ? 'claude'
                        : rawFlavor === 'codex'
                            ? 'codex'
                            : undefined;
            const rawModel = typeof meta?.modelMode === 'string' ? meta.modelMode.trim() : '';
            const rawMachineId = typeof meta?.machineId === 'string' ? meta.machineId.trim() : '';
            const rawPath = typeof meta?.path === 'string' ? meta.path.trim() : '';
            const orch = meta?.orchestration as { role?: unknown } | undefined;
            const dtBot = meta?.dingtalkBot as { mode?: unknown } | undefined;
            return {
                sessionId: row.id,
                ...(engine ? { engine } : {}),
                ...(rawModel && rawModel !== 'default' ? { model: rawModel.slice(0, 128) } : {}),
                ...(rawMachineId ? { machineId: rawMachineId.slice(0, 128) } : {}),
                ...(rawPath && rawPath.length <= 512 ? { path: rawPath } : {}),
                isWorker: orch?.role === 'worker',
                hasDispatchedWorker: hasDispatchedWorker(meta),
                isGroupBot: dtBot?.mode === 'group',
            };
        },
        onApprovalParked: async ({ accountId, mission }) => {
            const pending = mission.pendingApproval;
            if (!pending) return;
            await notifyMissionApprovalRequired(createUnifiedNotifierDeps(), {
                accountId,
                missionId: mission.id,
                missionTitle: mission.title,
                approvalId: pending.approvalId,
                toolName: pending.toolName,
                displaySummary: pending.displaySummary,
                reason: pending.reason,
                sessionId: mission.sessionId ?? null,
            });
        },
        onApprovalResolved: ({ accountId, missionId, approvalId, action }) => {
            const label = action === 'approved'
                ? '已在网页端批准放行'
                : action === 'rejected'
                    ? '已在网页端拒绝并暂停'
                    : '任务已在网页端取消';
            void dingtalkApprovalCards.markTargetResolved(`mission:${missionId}:${approvalId}`, label, accountId).catch(() => {});
        },
    });
    registerVoiceRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return {
                id: acct.id,
                role: multiAccountEnabled() ? acct.role : 'admin',
                enabled: acct.enabled,
            };
        },
    });
    const loadMarketplaceAccountIdentity = async (userId: string) => {
        const [acct, dtBinding] = await Promise.all([
            db.account.findUnique({ where: { id: userId }, select: { id: true, username: true, role: true, enabled: true } }),
            db.lmcDingtalkBinding.findUnique({
                where: { accountId: userId },
                select: {
                    corpId: true,
                    unionId: true,
                    userId: true,
                    lastCheckedAt: true,
                    offboardedAt: true,
                    deptIds: true,
                    primaryDeptId: true,
                    topDeptId: true,
                    topDeptName: true,
                    deptPath: true,
                    deptAncestorIds: true,
                },
            }),
        ]);
        if (!acct || !acct.enabled) return null;
        const adminNote = memberPolicyStore.getAdminNote(userId);
        const deptOverridden = Boolean(memberPolicyStore.listDepartmentOverrideIds([userId])[userId]);
        const rawDeptIds = Array.isArray(dtBinding?.deptIds)
            ? (dtBinding.deptIds as Array<string | number>)
            : [];
        const rawAncestorIds = Array.isArray(dtBinding?.deptAncestorIds)
            ? (dtBinding.deptAncestorIds as Array<string | number>)
            : [];
        return {
            accountId: acct.id,
            username: acct.username ?? null,
            displayName: adminNote?.trim() || acct.username?.trim() || null,
            role: multiAccountEnabled() ? acct.role : 'admin',
            corpId: dtBinding?.corpId ?? null,
            unionId: dtBinding?.unionId ?? null,
            dingtalkUserId: dtBinding?.userId ?? null,
            dingtalkOffboarded: dtBinding ? dtBinding.offboardedAt !== null : false,
            dingtalkCheckedAt: dtBinding?.lastCheckedAt ? Math.floor(dtBinding.lastCheckedAt.getTime() / 1000) : null,
            deptIds: rawDeptIds,
            primaryDeptId: dtBinding?.primaryDeptId ?? null,
            topDeptId: dtBinding?.topDeptId ?? null,
            topDeptName: dtBinding?.topDeptName ?? null,
            deptPath: dtBinding?.deptPath ?? null,
            deptAncestorIds: rawAncestorIds,
            deptOverridden,
        };
    };
    registerMemoryRoutes(app, { origin, verifyToken: token => lmcAuth.verifyToken(token) });
    registerMarketplaceRoutes(app, {
        memoryRuntime, memoryRevision, relayMemory,
        resolveGroupTopDeptId: sessionId => dingtalkBot.groupTopDeptId(sessionId),
        listGroupActiveSpecialists: () => specialistStore.listSpecialists()
            .filter(s => s.triggers.manualEnabled && isGroupPublicSpecialist(s))
            .map(({ id, name, role, duty, isHrSpecialist }) => ({ id, name, role, duty, ...(isHrSpecialist ? { isHrSpecialist: true } : {}) })),
        resolveGroupPrincipal: (sessionId, hostId) => {
            if (!hasLiveGroupSpeaker(sessionId)) return null;
            const target = dingtalkBot.resolveDingtalkGroupReplyTarget(sessionId) ?? personalBots.resolveDingtalkGroupReplyTarget(sessionId);
            return target ? { hostId, personalOwnerAccountId: target.personalOwnerAccountId, conversationId: target.conversationId, speakerStaffId: target.senderStaffId,
                speakerId: getActiveGroupSpeakerAccountId(sessionId) } : null;
        },
        isCurrentGroupSpeaker: (identity, staffId, owner) => {
            if (!identity.corpId || !staffId || identity.dingtalkUserId !== staffId) return false;
            if (!owner) return identity.corpId === resolveDingtalkRuntime().credentials?.corpId;
            if (owner !== identity.accountId || !resolveDingtalkBotAccess(identity.role === 'admin' ? 'admin' : 'member',
                memberPolicyStore.getDingtalkBotAccess(owner)).personalBot) return false;
            const app = personalBotStore.runtime(owner, true).credentials;
            return !!app && (!app.corpId || app.corpId === identity.corpId);
        },
        allowGroupBusiness: (conversationId, owner) => {
            const runtime = owner ? personalBotStore.runtime(owner, true) : resolveDingtalkRuntime();
            return !!runtime.botActive && !!runtime.botAllowGroup && runtime.botAllowedGroups.includes(conversationId);
        },
        allowMemberInheritance: id => !memberPolicyStore.isApprovalPending(id),
        resolveMemberProject: async (accountId, sessionId, machineId) => {
            const device = await db.lmcDeviceRun.findFirst({ where: { accountId, sessionId, machineId }, select: { sessionId: true } });
            if (!device) return null;
            const row = await db.session.findFirst({ where: { id: sessionId, accountId },
                select: { tag: true, metadata: true, dataEncryptionKey: true, account: { select: { enabled: true, username: true } } } });
            if (!row?.dataEncryptionKey || !row.account.enabled || isSpecialistServiceUsername(row.account.username)) return null;
            const meta = await db.$transaction(tx => lmcAuth.withResourceKey(tx,
                { accountId, ownerKey: row.dataEncryptionKey!, keyMode: 'sealed' },
                key => decryptResourceJson(key, row.metadata))) as Record<string, unknown> | null;
            if (!meta?.sharedDevice || meta.machineId !== machineId || !await readableSource(row.tag, meta)) return null;
            const project = (meta.sharedLaunch as { project?: unknown } | undefined)?.project ?? 'default';
            if (typeof project !== 'string' || !project.trim() || /[\\/]/.test(project) || project.includes('..')) return null;
            return { accountId, username: memberPolicyStore.resolveRuntimeUsername(accountId, row.account.username) ?? undefined, project };
        },
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        resolveSpecialistMemory: (accountId, scope) => resolveSpecialistMemoryGrant(accountId, scope, async id => {
            const [identity, departments] = await Promise.all([
                loadMarketplaceAccountIdentity(id), resolveAccountDepartments([id]).catch(() => null),
            ]);
            if (!identity || identity.dingtalkOffboarded || isSpecialistServiceUsername(identity.username)
                || memberPolicyStore.isApprovalPending(id)) return null;
            return { username: memberPolicyStore.resolveRuntimeUsername(id, identity.username), topDeptId: departments?.get(id)?.topDeptId };
        }),
        resolveSpecialistAllowedItemIds: (specialistId?: string, runId?: string) => {
            if (runId) {
                const run = specialistStore.getRun(runId);
                if (run?.executionSnapshot?.allowedMarketplaceItemIds) {
                    return run.executionSnapshot.allowedMarketplaceItemIds;
                }
            }
            if (specialistId) {
                const spec = specialistStore.getSpecialist(specialistId);
                if (spec) return spec.execution.allowedMarketplaceItemIds;
            }
            return [];
        },
        resolveSpecialistIdentityAccountId: (specialistId?: string, runId?: string) => {
            if (!runId) return null;
            const run = specialistStore.getRun(runId);
            if (!run) return null;
            if (specialistId && run.specialistId !== specialistId) return null;
            // Group attribution never delegates a personal identity to the runtime.
            if (run.dingtalkGroupReplyTarget) return null;
            if (run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled') {
                return null;
            }
            // Human-dispatched runs strictly carry the dispatching member's own identity & RBAC
            // (never escalating to the specialist owner or admin).
            if (run.triggeredByAccountId) {
                return run.triggeredByAccountId;
            }
            // Autonomous schedule/webhook runs (no human dispatcher) fall back strictly to the
            // specialist's configured owner account for downstream audit & directory checks.
            if (run.triggerKind === 'schedule' || run.triggerKind === 'webhook') {
                const spec = specialistStore.getSpecialist(run.specialistId);
                return spec?.ownerAccountId ?? null;
            }
            return null;
        },
        listActiveSpecialistsDigest: (accountId, role, audienceCtx) => {
            try {
                return specialistStore
                    .listSpecialists()
                    .filter((s) => s.enabled && s.triggers.manualEnabled && isSpecialistVisibleToAccount(s, accountId, role, audienceCtx))
                    .map((s) => ({
                        id: s.id,
                        name: s.name,
                        role: s.role,
                        duty: s.duty,
                        ...(s.isHrSpecialist ? { isHrSpecialist: true } : {}),
                    }));
            } catch {
                return [];
            }
        },
        loadAccountRole: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return {
                id: acct.id,
                role: multiAccountEnabled() ? acct.role : 'admin',
                enabled: acct.enabled,
            };
        },
        loadAccountIdentity: loadMarketplaceAccountIdentity,
        loadAuthorProfile: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, username: true } });
            if (!acct) return null;
            const department = (await resolveAccountDepartments([acct.id]).catch(() => null))?.get(acct.id) ?? null;
            return {
                name: memberPolicyStore.getAdminNote(acct.id)?.trim() || acct.username?.trim() || '',
                ...(department ? { department: department.topDeptName } : {}),
            };
        },
        loadAccountAudienceContext,
        resolveAllowedPersonalPrivateIps: async (userId: string) => {
            const forbidden = await collectRegisteredAgentHostTargets(userId);
            return resolveAllowedPersonalPrivateIps(userId, forbidden);
        },
        listAudienceOptions: async () => {
            const [rows, knownDepts, bindings] = await Promise.all([
                db.account.findMany({
                    where: withHumanAccountWhere(),
                    select: { id: true, username: true, role: true, enabled: true, createdAt: true },
                    orderBy: { createdAt: 'asc' },
                }),
                prismaDepartmentStore().listDepartments().catch(() => []),
                db.lmcDingtalkBinding.findMany({
                    select: {
                        accountId: true,
                        corpId: true,
                        deptIds: true,
                        primaryDeptId: true,
                        topDeptId: true,
                        leafDeptId: true,
                        deptAncestorIds: true,
                    },
                    take: 5000,
                }),
            ]);
            const resolvedMap = await resolveAccountDepartments(rows.map((r) => r.id)).catch(() => new Map());
            const bindingByAccount = new Map(bindings.map((b) => [b.accountId, b]));
            const parentByKey = new Map<string, string | null>();
            const parentById = new Map<string, string | null>();
            for (const d of knownDepts) {
                parentByKey.set(`${d.corpId}:${d.deptId}`, d.parentId);
                if (!parentById.has(d.deptId)) parentById.set(d.deptId, d.parentId);
            }
            const multi = multiAccountEnabled();
            const deptMemberCounts = new Map<string, number>();
            const members = rows.map((acct) => {
                const resolved = resolvedMap.get(acct.id) ?? null;
                const dt = bindingByAccount.get(acct.id) ?? null;
                const deptSet = new Set<string>();
                const addWithAncestors = (rawId: unknown) => {
                    const start = typeof rawId === 'number' && Number.isFinite(rawId)
                        ? String(Math.trunc(rawId))
                        : typeof rawId === 'string'
                            ? rawId.trim()
                            : '';
                    let cur: string | null = start;
                    let guard = 0;
                    while (cur && cur !== '1' && guard < 32) {
                        if (deptSet.has(cur)) break;
                        deptSet.add(cur);
                        const nextParent: string | null = (dt?.corpId ? parentByKey.get(`${dt.corpId}:${cur}`) : undefined)
                            ?? parentById.get(cur)
                            ?? null;
                        cur = nextParent;
                        guard += 1;
                    }
                };
                if (resolved?.overridden) {
                    resolved.ancestorIds.forEach(addWithAncestors);
                    addWithAncestors(resolved.primaryDeptId);
                    addWithAncestors(resolved.topDeptId);
                    addWithAncestors(resolved.leafDeptId);
                } else {
                    if (resolved) {
                        resolved.ancestorIds.forEach(addWithAncestors);
                        addWithAncestors(resolved.primaryDeptId);
                        addWithAncestors(resolved.topDeptId);
                        addWithAncestors(resolved.leafDeptId);
                    }
                    if (dt) {
                        if (Array.isArray(dt.deptIds)) dt.deptIds.forEach(addWithAncestors);
                        if (Array.isArray(dt.deptAncestorIds)) dt.deptAncestorIds.forEach(addWithAncestors);
                        addWithAncestors(dt.primaryDeptId);
                        addWithAncestors(dt.topDeptId);
                        addWithAncestors(dt.leafDeptId);
                    }
                }
                const deptIds = [...deptSet];
                if (acct.enabled) {
                    for (const d of deptIds) {
                        deptMemberCounts.set(d, (deptMemberCounts.get(d) ?? 0) + 1);
                    }
                }
                const adminNote = memberPolicyStore.getAdminNote(acct.id)?.trim();
                return {
                    id: acct.id,
                    username: acct.username ?? null,
                    displayName: adminNote || acct.username?.trim() || acct.id,
                    role: (multi ? acct.role : 'admin') as AccountRole,
                    enabled: acct.enabled,
                    deptIds,
                    deptPath: resolved?.deptPath ?? null,
                    topDeptName: resolved?.topDeptName ?? null,
                };
            });
            const departments = knownDepts
                .filter((d) => d.deptId !== '1')
                .map((d) => ({
                    corpId: d.corpId,
                    deptId: d.deptId,
                    name: d.name,
                    parentId: d.parentId === '1' ? null : d.parentId,
                    memberCount: deptMemberCounts.get(d.deptId) ?? 0,
                }));
            return { departments, members };
        },
        listTeamAccounts: async () => {
            const rows = await db.account.findMany({
                where: withHumanAccountWhere(),
                select: { id: true, username: true, role: true, enabled: true, createdAt: true },
                orderBy: { createdAt: 'asc' },
            });
            const multi = multiAccountEnabled();
            return rows.map((acct) => ({
                id: acct.id,
                username: acct.username ?? null,
                role: multi ? acct.role : 'admin',
                enabled: acct.enabled,
                createdAt: acct.createdAt.getTime(),
            }));
        },
        onAdminMutation: async ({ actorId, targetAccountId, action, detail }) => {
            if (multiAccountEnabled()) {
                try {
                    await db.lmcAccessAudit.create({
                        data: {
                            actorId,
                            targetId: targetAccountId ?? 'marketplace',
                            kind: 'account',
                            action,
                            after: (detail ?? {}) as unknown as Prisma.InputJsonValue,
                        },
                    });
                } catch {
                    // Best-effort audit record; never fail state persistence.
                }
                if (targetAccountId) {
                    notifyAccountAccessChanged([actorId, targetAccountId]);
                }
            }
        },
        onCommunityPendingReview: async (input) => {
            await notifyMarketplacePendingReview(createUnifiedNotifierDeps(), input);
        },
        onCommunityReviewed: async (input) => {
            if (input.itemId && (input.action === 'approve' || input.action === 'reject' || input.action === 'promote_to_team')) {
                void dingtalkApprovalCards.markTargetResolved(
                    `marketplace:${input.itemId}`,
                    input.action === 'reject' ? '已在网页端退回修改' : '已在网页端审核通过',
                    input.actorAccountId,
                ).catch(() => {});
            }
            await notifyMarketplaceReviewOutcome(createUnifiedNotifierDeps(), input);
        },
        onCommentCreated: async (input) => {
            await notifyMarketplaceComment(createUnifiedNotifierDeps(), input);
        },
    });
    const leaderboardUsageLoader = createLeaderboardUsageBucketLoader({ db });
    const allowWarmup = process.env.NODE_ENV !== 'test' && !process.env.VITEST;
    let cancelPendingWarmup: (() => void) | null = null;
    setLeaderboardUsageCacheInvalidator(() => {
        leaderboardUsageLoader.invalidate();
        if (allowWarmup) {
            cancelPendingWarmup?.();
            cancelPendingWarmup = leaderboardUsageLoader.scheduleWarmup(250);
        }
    });
    if (allowWarmup) {
        cancelPendingWarmup = leaderboardUsageLoader.scheduleWarmup(3_000);
    }
    const listTeamBoardMembers = async () => {
        const rows = (await db.account.findMany({
            where: withHumanAccountWhere({ enabled: true }),
            select: { id: true, username: true, avatar: true, role: true },
            orderBy: { createdAt: 'asc' },
        })).filter((acct) => !memberPolicyStore.isApprovalPending(acct.id));
        const departments = await resolveAccountDepartments(rows.map((acct) => acct.id)).catch(() => null);
        return rows.map((acct) => {
            const department = departments?.get(acct.id) ?? null;
            return {
                id: acct.id,
                displayName: memberPolicyStore.getAdminNote(acct.id)?.trim() || acct.username?.trim() || acct.id.slice(0, 8),
                avatarUrl: (() => { const avatarObj = acct.avatar && typeof acct.avatar === 'object' ? acct.avatar as { path?: unknown; url?: unknown } : null; return typeof avatarObj?.path === 'string' && avatarObj.path.trim() ? getPublicUrl(avatarObj.path.trim()) : typeof avatarObj?.url === 'string' && avatarObj.url.trim() ? avatarObj.url.trim() : null; })(),
                department: department ? { topDeptId: department.topDeptId, topDeptName: department.topDeptName } : null,
                role: multiAccountEnabled() ? acct.role : 'member',
            };
        });
    };
    const loadHonorAccountRole = async (userId: string) => {
        const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
        if (!acct) return null;
        return { id: acct.id, role: multiAccountEnabled() ? acct.role : 'admin', enabled: acct.enabled };
    };
    const leaderboardHandle = registerLeaderboardRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccountRole: loadHonorAccountRole,
        listMembers: listTeamBoardMembers,
        loadUsageEvents: (window) => leaderboardUsageLoader.loadWindow(window),
        loadParallelEvents: (window, memberAccountIds) => loadParallelEvents(db, window, memberAccountIds),
        loadDingtalkAuditEvents: async (window) => {
            const rows = await db.lmcAccessAudit.findMany({
                where: {
                    action: { in: ['dingtalk.forward.send', 'briefing.send_dm'] },
                    createdAt: {
                        ...(window.sinceMs !== null ? { gte: new Date(window.sinceMs) } : {}),
                        lt: new Date(window.untilMs),
                    },
                },
                select: { actorId: true, action: true, after: true, createdAt: true },
                orderBy: { createdAt: 'desc' },
                take: 20_000,
            });
            const events: Array<{ accountId: string; kind: 'share' | 'active_dm'; timestampMs: number }> = [];
            for (const row of rows) {
                if (!row.actorId) continue;
                const ts = row.createdAt.getTime();
                const after = row.after && typeof row.after === 'object' ? row.after as { sentCount?: unknown } : null;
                const sentCount = after?.sentCount;
                if (typeof sentCount !== 'number' || !Number.isInteger(sentCount) || sentCount <= 0) continue;
                if (row.action === 'dingtalk.forward.send') {
                    events.push({ accountId: row.actorId, kind: 'share', timestampMs: ts });
                } else if (row.action === 'briefing.send_dm') {
                    events.push({ accountId: row.actorId, kind: 'active_dm', timestampMs: ts });
                }
            }
            return events;
        },
    });
    registerHonorRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccountRole: loadHonorAccountRole,
        listMembers: listTeamBoardMembers,
        ensureSynced: () => leaderboardHandle.warmHonors(),
        onMedalGranted: async (input) => {
            await notifySpecialMedalGranted(createUnifiedNotifierDeps(), input);
        },
        onWorkshopSubmitted: async (input) => {
            await notifyWorkshopSubmitted(createUnifiedNotifierDeps(), input);
        },
        onWorkshopReviewed: async (input) => {
            await notifyWorkshopReviewed(createUnifiedNotifierDeps(), input);
        },
        onWorkshopRoyaltyEarned: async (input) => {
            await notifyWorkshopRoyaltyEarned(createUnifiedNotifierDeps(), input);
        },
    });
    const loadHostAccount = async (userId: string) => {
        const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
        if (!acct) return null;
        return {
            id: acct.id,
            role: multiAccountEnabled() ? acct.role : 'admin',
            enabled: acct.enabled,
        };
    };
    registerBriefingRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccountRole: loadHostAccount,
        isExecutiveBriefingEnabled: (accountId: string) => memberPolicyStore.getExecutiveBriefing(accountId),
        isBriefingsAdmin: (accountId: string) => memberPolicyStore.getBriefingsAdmin(accountId),
        listQuickAskMcpHints: async (viewer) => {
            const [audienceCtx, identity] = await Promise.all([
                loadAccountAudienceContext(viewer.accountId).catch(() => null),
                loadMarketplaceAccountIdentity(viewer.accountId).catch(() => null),
            ]);
            return marketplaceStore.listQuickAskMcpHints(viewer.accountId, viewer.role, audienceCtx, identity);
        },
        listMemberNames: async () => {
            const rows = await db.account.findMany({ where: withHumanAccountWhere({ enabled: true }), select: { id: true, username: true } });
            const map: Record<string, string> = {};
            for (const row of rows) {
                map[row.id] = memberPolicyStore.getAdminNote(row.id)?.trim() || row.username?.trim() || row.id.slice(0, 8);
            }
            return map;
        },
        specialistMetrics: async visible => {
            const { loadIdentityUsage } = await import('../app/api/usageAnalytics');
            const now = Date.now();
            const since = now - 7 * 86400_000;
            const ids = new Set(visible.map(s => s.id));
            const snapshot = specialistStore.readSnapshot();
            const accounts = snapshot.specialists.flatMap(s => ids.has(s.id) && s.serviceAccountId
                ? [{ id: s.serviceAccountId, username: specialistServiceUsername(s.id) }] : []);
            const runs = snapshot.runs.filter(run => ids.has(run.specialistId) && run.createdAt >= since);
            const { specialist } = (await loadIdentityUsage(accounts, since, now)).identityBreakdown;
            return { activeSpecialists: new Set(runs.map(run => run.specialistId)).size, runs7d: runs.length,
                completed7d: runs.filter(run => run.status === 'completed').length,
                failed7d: runs.filter(run => run.status === 'failed').length,
                tokens7d: specialist.totalTokens, cost7d: specialist.totalCost };
        },
        listLiveSpecialists: async (viewer) => {
            const audienceCtx = viewer.role === 'admin'
                ? null
                : await loadAccountAudienceContext(viewer.accountId).catch(() => null);
            return specialistStore.listLiveReadingRoomSpecialists(Date.now(), {
                accountId: viewer.accountId,
                role: viewer.role,
                audienceCtx,
            });
        },
        getSharedKnowledgeOverview: () => defaultSharedKnowledgeClient.getOverview(),
        querySharedKnowledge: (opts) => defaultSharedKnowledgeClient.query(opts),
        getExecutiveResourceDeck: async (viewer) => {
            if (!isNativeResourceHubEnabled()) {
                return {
                    enabled: false,
                    pendingReview: [],
                    pinnedDashboards: [],
                    globalPinned: [],
                    recentHighlights: [],
                    unreadSubmittedCount: 0,
                    totalVisibleCount: 0,
                };
            }
            const rows = await db.account.findMany({ where: withHumanAccountWhere({ enabled: true }), select: { id: true, username: true, firstName: true, lastName: true } });
            const memberNames: Record<string, string> = {};
            for (const row of rows) {
                const full = [row.firstName, row.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
                memberNames[row.id] = memberPolicyStore.getAdminNote(row.id)?.trim() || full || row.username?.trim() || row.id.slice(0, 8);
            }
            const defaultPinnedResourceIds = briefingStore.getExecutiveHome()?.defaultPinnedResourceIds ?? [];
            return nativeResourceHubStore.buildExecutiveResourceDeck({
                ...viewer,
                isResourceHubAdmin: viewer.role === 'admin' || memberPolicyStore.getResourceHubAdmin(viewer.accountId),
            }, memberNames, { defaultPinnedResourceIds });
        },
        resolveLinkedResources: async (resourceIds, viewer) => {
            if (!isNativeResourceHubEnabled() || resourceIds.length === 0) return [];
            const rows = await db.account.findMany({ where: withHumanAccountWhere({ enabled: true }), select: { id: true, username: true, firstName: true, lastName: true } });
            const memberNames: Record<string, string> = {};
            for (const row of rows) {
                const full = [row.firstName, row.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
                memberNames[row.id] = memberPolicyStore.getAdminNote(row.id)?.trim() || full || row.username?.trim() || row.id.slice(0, 8);
            }
            const effectiveViewer = {
                ...viewer,
                isResourceHubAdmin: viewer.role === 'admin' || memberPolicyStore.getResourceHubAdmin(viewer.accountId),
            };
            const visible: import('./resourceHub/nativeStore').ClientNativeResource[] = [];
            for (const rid of resourceIds) {
                const found = nativeResourceHubStore.getResourceForViewer(rid, effectiveViewer, {
                    memberNames,
                    includeDetailLists: false,
                });
                if (found) visible.push(found.client);
            }
            return visible;
        },
        readResourceExcerpt: async (resourceId, viewer) => {
            if (!isNativeResourceHubEnabled()) return null;
            const rows = await db.account.findMany({ where: withHumanAccountWhere({ enabled: true }), select: { id: true, username: true, firstName: true, lastName: true } });
            const memberNames: Record<string, string> = {};
            for (const row of rows) {
                const full = [row.firstName, row.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
                memberNames[row.id] = memberPolicyStore.getAdminNote(row.id)?.trim() || full || row.username?.trim() || row.id.slice(0, 8);
            }
            const found = nativeResourceHubStore.getResourceForViewer(resourceId, {
                ...viewer,
                isResourceHubAdmin: viewer.role === 'admin' || memberPolicyStore.getResourceHubAdmin(viewer.accountId),
            }, {
                memberNames,
                includeDetailLists: false,
            });
            if (!found) return null;
            let textExcerpt = '';
            let truncated = false;
            if (found.record.hosted && found.record.assetFile) {
                const bytes = readNativeHtmlAsset(found.record.assetFile);
                if (bytes) {
                    const extracted = extractReadableTextFromHtml(bytes, 4_000);
                    textExcerpt = extracted.text;
                    truncated = extracted.truncated;
                }
            }
            return { resource: found.client, textExcerpt, truncated };
        },
        quickAskSession: {
            warm: async ({ accountId, role, engine: requestedEngine, forceNew }) => {
                const allowedEngines = await resolveClusterAllowedEngines(accountId);
                if (allowedEngines.length === 0) {
                    return { mode: 'client_owned', sessionId: null, reused: false, ready: false };
                }
                const policy = resolveEffectiveMemberPolicy(accountId, role);
                const workerOnly = (role === 'admin' || role === 'executive') ? new Set<string>() : new Set(policy.modelPolicy.workerOnlyEngines ?? []);
                const poolAccess = await resolveAccountClusterPoolAccess(accountId, role);
                let nodes = (await loadClusterNodes(clusterPoolLoadOpts(poolAccess)))
                    .filter((n) => n.active && (n.ownerId !== accountId || role === 'admin'));
                const canFallbackDefault = !poolAccess.unrestricted
                    && !poolAccess.allowedPoolIds?.includes('default')
                    && poolAllowsFallbackToDefault(poolAccess.primaryPoolId);
                if (nodes.length === 0 && role !== 'admin' && canFallbackDefault) {
                    nodes = (await loadClusterNodes({ poolId: 'default' }))
                        .filter((n) => n.active && n.ownerId !== accountId);
                }
                if (nodes.length === 0) {
                    return { mode: 'client_owned', sessionId: null, reused: false, ready: false };
                }
                const onlineNodeIds = new Set(nodes.map((n) => n.machineId));
                // Quick Ask strictly uses Gemini (`agy`), never falling back to Claude or Codex.
                const preferredOrder: Array<'agy'> = ['agy'];
                const interactiveAllowed = preferredOrder.filter(
                    (eng) => allowedEngines.includes(eng)
                        && !workerOnly.has(eng)
                        && nodes.some((n) => n.cliAvailability[eng] === true),
                );
                const chosenEngine = requestedEngine === 'agy' && interactiveAllowed.includes('agy')
                    ? 'agy'
                    : interactiveAllowed[0];
                if (!chosenEngine) {
                    return { mode: 'client_owned', sessionId: null, reused: false, ready: false };
                }

                // Pick lowest-latency authorized Gemini model + effort for fast Reading Room Q&A without violating member policy.
                const canUse = (modelMode?: string, effortLevel?: string): boolean => {
                    try {
                        assertModelSelectionAllowed({
                            role,
                            policy,
                            engine: chosenEngine,
                            modelMode: modelMode ?? null,
                            effortLevel: effortLevel ?? null,
                            fastMode: null,
                            sessionRole: 'interactive',
                        });
                        return true;
                    } catch {
                        return false;
                    }
                };
                const isGeminiQuickModel = (id: string): boolean => {
                    const lower = id.trim().toLowerCase();
                    return lower.startsWith('gemini-') && !lower.includes('orchestrator');
                };
                const rankFastGemini = (id: string): number => {
                    const lower = id.trim().toLowerCase();
                    if (lower.includes('hydrogen') || lower.includes('flash-lite')) return 0;
                    if (lower.includes('helium') || lower.includes('flash')) return 1;
                    if (lower.includes('neon')) return 2;
                    return 3;
                };
                // Antigravity writes effort-suffixed wire IDs (e.g. `gemini-4-hydrogen-low`) into metadata.modelMode.
                const baseGeminiModelId = (id: string): string =>
                    id.trim().toLowerCase().replace(/-(?:low|medium|high|xhigh|max)$/i, '');
                const liveEffortsByModel = new Map<string, string[] | null>();
                const collectCatalogModels = (includeStale: boolean): string[] => {
                    const seen = new Set<string>();
                    const out: string[] = [];
                    for (const node of nodes) {
                        if (node.cliAvailability.agy !== true) continue;
                        const rawCat = node.modelCatalogs?.agy;
                        const isStale = Boolean(
                            rawCat && typeof rawCat === 'object' && !Array.isArray(rawCat)
                            && (rawCat as { stale?: unknown }).stale === true,
                        );
                        if (isStale && !includeStale) continue;
                        const models = Array.isArray(rawCat)
                            ? rawCat
                            : (rawCat && typeof rawCat === 'object' && Array.isArray((rawCat as { models?: unknown }).models)
                                ? (rawCat as { models: unknown[] }).models
                                : []);
                        for (const entry of models) {
                            const id = typeof entry === 'string'
                                ? entry.trim()
                                : (entry && typeof entry === 'object' && typeof (entry as { id?: unknown }).id === 'string'
                                    ? (entry as { id: string }).id.trim()
                                    : '');
                            if (!id || !isGeminiQuickModel(id)) continue;
                            if (entry && typeof entry === 'object' && Array.isArray((entry as { efforts?: unknown }).efforts)) {
                                const efforts = (entry as { efforts: unknown[] }).efforts
                                    .filter((e): e is string => typeof e === 'string' && e.trim().length > 0)
                                    .map((e) => e.trim());
                                if (!liveEffortsByModel.has(id)) {
                                    liveEffortsByModel.set(id, efforts);
                                }
                            } else if (!liveEffortsByModel.has(id)) {
                                liveEffortsByModel.set(id, null);
                            }
                            if (seen.has(id)) continue;
                            seen.add(id);
                            out.push(id);
                        }
                    }
                    return out.sort((a, b) => rankFastGemini(a) - rankFastGemini(b));
                };
                const freshNodeGeminiModels = collectCatalogModels(false);
                const liveNodeGeminiModels = freshNodeGeminiModels.length > 0
                    ? freshNodeGeminiModels
                    : collectCatalogModels(true);
                const workerOnlyModels = new Set(
                    (role === 'admin' || role === 'executive')
                        ? []
                        : (policy.modelPolicy.workerOnlyModels?.[chosenEngine] ?? []).map((m) => m.trim().toLowerCase()),
                );
                const rawAllowedModels = (policy.modelPolicy.allowedModels?.[chosenEngine] ?? [])
                    .map((m) => m.trim())
                    .filter(Boolean);
                const allowedEngineModels = rawAllowedModels
                    .filter((m) => isGeminiQuickModel(m) && !workerOnlyModels.has(m.toLowerCase()))
                    .sort((a, b) => rankFastGemini(a) - rankFastGemini(b));
                const orderedModels = Array.from(new Set(
                    liveNodeGeminiModels.length > 0
                        ? liveNodeGeminiModels
                        : (rawAllowedModels.length > 0
                            ? allowedEngineModels
                            : [
                                'gemini-4-hydrogen',
                                'gemini-3.1-flash-lite-preview',
                                'gemini-helium',
                                'gemini-3-flash-preview',
                                'gemini-4-neon',
                            ]),
                ))
                    .filter((m) => isGeminiQuickModel(m) && !workerOnlyModels.has(m.toLowerCase()))
                    .sort((a, b) => rankFastGemini(a) - rankFastGemini(b));
                const fastCandidates: Array<{ modelMode: string; effortLevel?: string }> = [];
                for (const m of orderedModels) {
                    const advertisedEfforts = liveEffortsByModel.get(m);
                    if (Array.isArray(advertisedEfforts)) {
                        if (advertisedEfforts.length === 0) {
                            fastCandidates.push({ modelMode: m });
                        } else {
                            for (const want of ['low', 'medium', 'high']) {
                                if (advertisedEfforts.includes(want)) {
                                    fastCandidates.push({ modelMode: m, effortLevel: want });
                                }
                            }
                            fastCandidates.push({ modelMode: m });
                        }
                    } else {
                        fastCandidates.push(
                            { modelMode: m, effortLevel: 'low' },
                            { modelMode: m, effortLevel: 'medium' },
                            { modelMode: m },
                        );
                    }
                }
                const chosenProfile = fastCandidates.find((c) => canUse(c.modelMode, c.effortLevel));
                if (!chosenProfile) {
                    return { mode: 'client_owned', sessionId: null, reused: false, ready: false };
                }

                const wantConfidential = role === 'admin' || role === 'executive' || memberPolicyStore.getExecutiveBriefing(accountId);
                // Try instant reuse of an already-active lightweight Gemini Quick Ask session on a healthy online node.
                if (!forceNew) {
                    const cutoff = new Date(Date.now() - 12 * 60 * 60 * 1000);
                    const recentRuns = await db.lmcDeviceRun.findMany({
                        where: {
                            accountId,
                            engine: chosenEngine,
                            updatedAt: { gte: cutoff },
                        },
                        orderBy: { updatedAt: 'desc' },
                        take: 20,
                        select: { sessionId: true, machineId: true, engine: true },
                    });
                    const candidateIds = recentRuns
                        .filter((r) => onlineNodeIds.has(r.machineId))
                        .map((r) => r.sessionId);
                    if (candidateIds.length > 0) {
                        const liveSessions = await db.session.findMany({
                            where: { id: { in: candidateIds }, accountId, active: true },
                            select: { id: true, tag: true, seq: true, metadata: true, dataEncryptionKey: true, updatedAt: true },
                            orderBy: { updatedAt: 'desc' },
                        });
                        for (const s of liveSessions) {
                            if (s.seq >= 40 || !s.dataEncryptionKey) continue;
                            // Executive Quick Ask sessions must never reuse legacy pre-confidential warm sessions.
                            if (wantConfidential && !isConfidentialSessionTag(s.tag)) continue;
                            try {
                                const meta = await db.$transaction((tx) => lmcAuth.withResourceKey(
                                    tx,
                                    { accountId, ownerKey: s.dataEncryptionKey!, keyMode: 'sealed' },
                                    (key) => decryptResourceJson(key, s.metadata),
                                )) as Record<string, unknown> | null;
                                if (typeof meta?.flavor === 'string' && meta.flavor !== 'agy') continue;
                                // Independently require BOTH confidential tag AND decrypted metadata confidential marker on warm reuse.
                                if (wantConfidential && confidentialScopeFromSessionMetadata(meta)?.confidential !== true) continue;
                                const qa = meta?.loungeQuickAsk as { mode?: unknown } | null | undefined;
                                if (qa?.mode === 'quick_ask') {
                                    if (meta?.quickAskPromotedAt) continue;
                                    const sl = meta?.sharedLaunch as { modelMode?: unknown; effortLevel?: unknown } | null | undefined;
                                    const launchedModel = typeof sl?.modelMode === 'string' ? sl.modelMode : null;
                                    const launchedEffort = typeof sl?.effortLevel === 'string' ? sl.effortLevel : null;
                                    const currentModel = typeof meta?.modelMode === 'string'
                                        ? meta.modelMode
                                        : launchedModel;
                                    const currentEffort = typeof meta?.effortLevel === 'string'
                                        ? meta.effortLevel
                                        : launchedEffort;
                                    // Skip sessions promoted/mutated away from their lightweight launch profile or running a slower tier.
                                    if (currentEffort === 'high' || currentEffort === 'xhigh') continue;
                                    if (launchedEffort && currentEffort && currentEffort !== launchedEffort) continue;
                                    if (launchedModel && currentModel && baseGeminiModelId(currentModel) !== baseGeminiModelId(launchedModel)) continue;
                                    if (chosenProfile.modelMode && currentModel && rankFastGemini(currentModel) > rankFastGemini(chosenProfile.modelMode)) {
                                        continue;
                                    }
                                    return {
                                        mode: 'cluster',
                                        sessionId: s.id,
                                        reused: true,
                                        ready: true,
                                        engine: chosenEngine,
                                        modelMode: currentModel,
                                        effortLevel: currentEffort,
                                    };
                                }
                            } catch {
                                // Ignore unreadable metadata and keep scanning.
                            }
                        }
                    }
                }

                const created = await createClusterRun({
                    actor: { userId: accountId, role },
                    sessionRole: 'interactive',
                    request: {
                        requestId: randomUUID(),
                        engine: chosenEngine,
                        title: 'Yulor 决策台 · 快问',
                        project: 'default',
                        ...(chosenProfile.modelMode ? { modelMode: chosenProfile.modelMode } : {}),
                        ...(chosenProfile.effortLevel ? { effortLevel: chosenProfile.effortLevel } : {}),
                    },
                    quickAskContext: { mode: 'quick_ask' },
                    ...(wantConfidential ? { confidentialContext: { mode: 'executive' } } : {}),
                });
                return {
                    mode: 'cluster',
                    sessionId: created.sessionId,
                    reused: false,
                    ready: true,
                    engine: chosenEngine,
                    modelMode: chosenProfile.modelMode ?? null,
                    effortLevel: chosenProfile.effortLevel ?? null,
                };
            },
        },
        hydrateExecutiveHome: async (config) => {
            const now = Date.now();
            const sevenDaysMs = 7 * 86_400_000;
            const oneHourAgo = now - 3600_000;
            const oneDayAgo = now - 86_400_000;
            const [nodes, teamMembers, recentLocalEvents, gatewayHealthRaw] = await Promise.all([
                loadClusterNodes({ reconcileStale: false }).catch(() => []),
                listTeamBoardMembers().catch(() => []),
                leaderboardUsageLoader.loadWindow({ sinceMs: now - sevenDaysMs, untilMs: now }).catch(() => []),
                collectControlPlaneServerHealth({
                    pingDatabase: async () => { await db.$queryRaw`SELECT 1`; },
                }).catch(() => null),
            ]);
            const samples: LiveMachineTelemetrySample[] = nodes.map((node) => {
                const ramPct = node.memory && node.memory.totalBytes > 0
                    ? ((node.memory.totalBytes - node.memory.availableBytes) / node.memory.totalBytes) * 100
                    : null;
                return {
                    machineId: node.machineId,
                    active: node.active === true,
                    cpuPercent: typeof node.cpu?.usagePct === 'number' ? node.cpu.usagePct : null,
                    ramPercent: ramPct,
                    diskPercent: null,
                    checkedAt: now,
                };
            });
            const gatewayHealth: LiveGatewayHealthSample | null = gatewayHealthRaw
                ? {
                    cpuPercent: Math.min(100, gatewayHealthRaw.cpu.loadPct),
                    ramPercent: Math.max(0, Math.min(100, Math.round(100 - gatewayHealthRaw.memory.availablePct))),
                    ok: gatewayHealthRaw.database.ok && gatewayHealthRaw.status !== 'tight',
                    checkedAt: gatewayHealthRaw.capturedAt,
                }
                : null;

            const extEvents = externalUsageStore.listEvents({ sinceMs: now - sevenDaysMs, untilMs: now });
            const allEvents = extEvents.length > 0 ? [...recentLocalEvents, ...extEvents] : recentLocalEvents;
            let tokens1h = 0;
            let tokens24h = 0;
            let requests1h = 0;
            let requests24h = 0;
            const sevenDaysAgo = now - sevenDaysMs;
            const tokens24hByAccount = new Map<string, number>();
            const tokens7dByAccount = new Map<string, number>();
            const requests1hByAccount = new Map<string, number>();
            for (const ev of allEvents) {
                const evTok = typeof ev.tokens === 'number' && Number.isFinite(ev.tokens) && ev.tokens > 0 ? ev.tokens : 0;
                const evReq = typeof ev.requests === 'number' && Number.isFinite(ev.requests) && ev.requests > 0 ? ev.requests : 1;
                const endMs = ev.endTimestampMs && ev.endTimestampMs > ev.timestampMs ? ev.endTimestampMs : ev.timestampMs;
                if (endMs <= ev.timestampMs) {
                    if (evTok > 0 && ev.timestampMs >= sevenDaysAgo && ev.timestampMs <= now) {
                        tokens7dByAccount.set(ev.accountId, (tokens7dByAccount.get(ev.accountId) ?? 0) + evTok);
                    }
                    if (ev.timestampMs >= oneDayAgo && ev.timestampMs <= now) {
                        tokens24h += evTok;
                        requests24h += evReq;
                        if (evTok > 0) {
                            tokens24hByAccount.set(ev.accountId, (tokens24hByAccount.get(ev.accountId) ?? 0) + evTok);
                        }
                    }
                    if (ev.timestampMs >= oneHourAgo && ev.timestampMs <= now) {
                        tokens1h += evTok;
                        requests1h += evReq;
                        requests1hByAccount.set(ev.accountId, (requests1hByAccount.get(ev.accountId) ?? 0) + evReq);
                    }
                } else {
                    const span = endMs - ev.timestampMs;
                    const ov7d = Math.max(0, Math.min(endMs, now) - Math.max(ev.timestampMs, sevenDaysAgo));
                    if (ov7d > 0 && evTok > 0) {
                        const part7d = Math.round(evTok * (ov7d / span));
                        if (part7d > 0) {
                            tokens7dByAccount.set(ev.accountId, (tokens7dByAccount.get(ev.accountId) ?? 0) + part7d);
                        }
                    }
                    const ov24 = Math.max(0, Math.min(endMs, now) - Math.max(ev.timestampMs, oneDayAgo));
                    if (ov24 > 0) {
                        const ratio = ov24 / span;
                        const part24 = Math.round(evTok * ratio);
                        tokens24h += part24;
                        requests24h += Math.max(1, Math.round(evReq * ratio));
                        if (part24 > 0) {
                            tokens24hByAccount.set(ev.accountId, (tokens24hByAccount.get(ev.accountId) ?? 0) + part24);
                        }
                    }
                    const ov1 = Math.max(0, Math.min(endMs, now) - Math.max(ev.timestampMs, oneHourAgo));
                    if (ov1 > 0) {
                        const ratio = ov1 / span;
                        const partReq1h = Math.max(1, Math.round(evReq * ratio));
                        tokens1h += Math.round(evTok * ratio);
                        requests1h += partReq1h;
                        requests1hByAccount.set(ev.accountId, (requests1hByAccount.get(ev.accountId) ?? 0) + partReq1h);
                    }
                }
            }

            const fleetConcurrency = getFleetLiveConcurrencySnapshot(now);
            const thinkingByMachine = new Map<string, number>();
            if (fleetConcurrency.thinkingSessionIds.length > 0) {
                const boundRuns = await db.lmcDeviceRun.findMany({
                    where: {
                        sessionId: { in: fleetConcurrency.thinkingSessionIds },
                        state: { in: ['pending', 'claimed', 'active'] },
                    },
                    select: { sessionId: true, machineId: true },
                }).catch(() => [] as Array<{ sessionId: string | null; machineId: string }>);
                const seenThinking = new Set<string>();
                for (const run of boundRuns) {
                    if (!run.sessionId || !run.machineId) continue;
                    const key = `${run.machineId}:${run.sessionId}`;
                    if (seenThinking.has(key)) continue;
                    seenThinking.add(key);
                    thinkingByMachine.set(run.machineId, (thinkingByMachine.get(run.machineId) ?? 0) + 1);
                }
            }

            const traffic1h = queryFleetTrafficRange(oneHourAgo, now, now);
            const traffic24h = queryFleetTrafficRange(oneDayAgo, now, now);
            const externalLive = externalUsageStore.getFreshLiveTelemetry(now);

            let maxConcurrencySum = 0;
            let clusterActiveSessionsSum = 0;
            let localPoolBusySum = 0;
            let localPoolActiveSum = 0;
            let siblingPoolBusySum = 0;
            let siblingPoolActiveSum = 0;
            const POOL_ENGINES = ['agy', 'claude', 'codex'] as const;
            for (const eng of POOL_ENGINES) {
                for (const agg of aggregateClusterPoolLoadBreakdown(nodes, eng).values()) {
                    localPoolBusySum += agg.directBusyRequests;
                    localPoolActiveSum += agg.directActiveSessions;
                    siblingPoolBusySum += agg.externalBusyRequests;
                    siblingPoolActiveSum += agg.externalActiveSessions;
                }
            }
            const nodeMetricsByMachineId: Record<string, LiveNodeThroughputSample> = {};
            for (const node of nodes) {
                const cap = typeof node.concurrencyLimits?.machineTotalLimit === 'number' && node.concurrencyLimits.machineTotalLimit > 0
                    ? node.concurrencyLimits.machineTotalLimit
                    : null;
                if (!node.active) {
                    nodeMetricsByMachineId[node.machineId] = {
                        activeConcurrency: 0,
                        activeSessions: 0,
                        maxConcurrency: cap,
                        traffic1hBytes: traffic1h.byMachine[node.machineId]?.aiTotalBytes ?? 0,
                        traffic24hBytes: traffic24h.byMachine[node.machineId]?.aiTotalBytes ?? 0,
                    };
                    continue;
                }
                if (cap !== null) {
                    maxConcurrencySum += cap;
                }
                let nodePoolBusy = 0;
                let nodePoolActive = 0;
                for (const eng of POOL_ENGINES) {
                    nodePoolBusy += node.pools[eng]?.busyRequests ?? 0;
                    nodePoolActive += node.pools[eng]?.activeSessions ?? 0;
                }
                const liveMachineRun = Math.max(
                    thinkingByMachine.get(node.machineId) ?? 0,
                    fleetConcurrency.byMachine[node.machineId]?.running ?? 0,
                    nodePoolBusy,
                );
                const liveMachineActive = Math.max(
                    node.activeRuns ?? 0,
                    fleetConcurrency.byMachine[node.machineId]?.active ?? 0,
                    nodePoolActive,
                );
                clusterActiveSessionsSum += liveMachineActive;
                nodeMetricsByMachineId[node.machineId] = {
                    activeConcurrency: liveMachineRun,
                    activeSessions: liveMachineActive,
                    maxConcurrency: cap,
                    traffic1hBytes: traffic1h.byMachine[node.machineId]?.aiTotalBytes ?? 0,
                    traffic24hBytes: traffic24h.byMachine[node.machineId]?.aiTotalBytes ?? 0,
                };
            }

            const localRunning = Math.max(fleetConcurrency.runningConcurrency, localPoolBusySum);
            const externalRunning = Math.max(externalLive.runningConcurrency, siblingPoolBusySum);
            const localActive = Math.max(
                fleetConcurrency.activeSessions,
                clusterActiveSessionsSum,
                localPoolActiveSum,
            );
            const externalActive = Math.max(externalLive.activeSessions, siblingPoolActiveSum);

            const throughput = {
                tokens1h: Math.round(tokens1h),
                tokens24h: Math.round(tokens24h),
                requests1h: Math.round(requests1h),
                requests24h: Math.round(requests24h),
                runningConcurrency: localRunning + externalRunning,
                activeSessions: localActive + externalActive,
                maxConcurrency: maxConcurrencySum > 0 ? maxConcurrencySum : null,
                traffic1hBytes: traffic1h.totalBytes + externalLive.traffic1hBytes,
                traffic24hBytes: traffic24h.totalBytes + externalLive.traffic24hBytes,
                capturedAt: now,
            };

            let liveTopologySummary: ExecutiveTopologySummary | null = null;
            if (teamMembers.length > 0) {
                const activeIds = new Set<string>();
                for (const ev of allEvents) activeIds.add(ev.accountId);
                const groupMap = new Map<string, {
                    id: string;
                    name: string;
                    total: number;
                    active: number;
                    runningConcurrency: number;
                    activeSessions: number;
                    requests1h: number;
                    tokens24h: number;
                    tokens7d: number;
                }>();
                for (const m of teamMembers) {
                    const gid = m.department?.topDeptId || 'other';
                    const gname = m.department?.topDeptName || '其他成员';
                    const prev = groupMap.get(gid);
                    const isAct = activeIds.has(m.id) ? 1 : 0;
                    const acctRun = (fleetConcurrency.byAccount[m.id]?.running ?? 0) + (externalLive.byAccount[m.id]?.running ?? 0);
                    const acctActiveSess = (fleetConcurrency.byAccount[m.id]?.active ?? 0) + (externalLive.byAccount[m.id]?.active ?? 0);
                    const acctReq1h = Math.round(requests1hByAccount.get(m.id) ?? 0);
                    const acctTok24 = Math.round(tokens24hByAccount.get(m.id) ?? 0);
                    const acctTok7d = Math.round(tokens7dByAccount.get(m.id) ?? 0);
                    if (prev) {
                        prev.total += 1;
                        prev.active += isAct;
                        prev.runningConcurrency += acctRun;
                        prev.activeSessions += acctActiveSess;
                        prev.requests1h += acctReq1h;
                        prev.tokens24h += acctTok24;
                        prev.tokens7d += acctTok7d;
                    } else {
                        groupMap.set(gid, {
                            id: gid,
                            name: gname,
                            total: 1,
                            active: isAct,
                            runningConcurrency: acctRun,
                            activeSessions: acctActiveSess,
                            requests1h: acctReq1h,
                            tokens24h: acctTok24,
                            tokens7d: acctTok7d,
                        });
                    }
                }
                const workstationGroups = [...groupMap.values()]
                    .sort((a, b) => b.total - a.total || a.name.localeCompare(b.name, 'zh-CN'))
                    .slice(0, 16);
                liveTopologySummary = {
                    totalMembers: teamMembers.length,
                    activeMembers: teamMembers.filter((m) => activeIds.has(m.id)).length,
                    activeWindowLabel: '近 7 天活跃',
                    workstationGroups,
                    throughput,
                };
            } else if (config.infraLedger?.servers?.length) {
                liveTopologySummary = {
                    totalMembers: 0,
                    activeMembers: 0,
                    workstationGroups: [],
                    throughput,
                };
            }
            return hydrateExecutiveHomeConfig(config, samples, now, liveTopologySummary, {
                gatewayHealth,
                nodeMetricsByMachineId,
            });
        },
        getMemberUsageSummary: async (opts) => {
            const nowMs = Date.now();
            const windowSpanMs = (opts.days + 2) * 86_400_000;
            const usageWindow = { sinceMs: nowMs - windowSpanMs, untilMs: nowMs };
            const [teamMembers, localEvents, weeklyRanks] = await Promise.all([
                listTeamBoardMembers(),
                leaderboardUsageLoader.loadWindow(usageWindow),
                leaderboardHandle.getWeeklyRanks(opts.tzOffsetMinutes),
            ]);
            const extEvents = externalUsageStore.listEvents(usageWindow);
            const allEvents = extEvents.length > 0 ? [...localEvents, ...extEvents] : localEvents;
            const memberNameById = new Map(teamMembers.map((m) => [m.id, m.displayName]));

            const highlights: UsageHighlightCandidate[] = [];
            // 1. Admin-curated usage highlights from Executive Home config
            const curated = briefingStore.getExecutiveHome()?.memberUsageHighlights ?? [];
            for (const h of curated) {
                highlights.push({
                    id: h.id,
                    scope: h.scope,
                    scopeKey: h.scopeKey,
                    title: h.title,
                    summary: h.summary,
                    metricTag: h.metricTag,
                    periodLabel: h.periodLabel,
                    authorName: h.authorName,
                    resourceId: h.resourceId,
                    timestampMs: nowMs,
                });
            }
            // 2. Recent (14d) approved public resources in Resource Hub
            if (isNativeResourceHubEnabled()) {
                try {
                    const publicRes = nativeResourceHubStore.listApprovedPublicResources(Object.fromEntries(memberNameById));
                    const cutoff14d = nowMs - 14 * 86_400_000;
                    for (const res of publicRes) {
                        if (res.updatedAt < cutoff14d) continue;
                        const summaryText = (res.conclusion || res.description || '').trim();
                        if (!summaryText) continue;
                        highlights.push({
                            id: `res_${res.id}`,
                            scope: 'member',
                            scopeKey: res.createdBy,
                            title: res.name.slice(0, 72),
                            summary: summaryText.slice(0, 180),
                            metricTag: res.type || res.project || '资源产出',
                            periodLabel: '近 14 天',
                            authorName: res.ownerName || res.createdByName,
                            resourceId: res.id,
                            timestampMs: res.updatedAt,
                        });
                    }
                } catch {
                    // Best-effort highlight enrichment
                }
            }
            // 3. Recent (14d) resolved community feedback/shares
            try {
                const cutoff14d = nowMs - 14 * 86_400_000;
                const fbItems = feedbackStore.list();
                for (const fb of fbItems) {
                    if (fb.board === 'feedback' && fb.status !== 'resolved') continue;
                    const ts = fb.statusUpdatedAt ?? fb.updatedAt ?? fb.createdAt;
                    if (ts < cutoff14d) continue;
                    const author = memberNameById.get(fb.authorAccountId) || fb.authorAccountId.slice(0, 8);
                    highlights.push({
                        id: `fb_${fb.id}`,
                        scope: 'member',
                        scopeKey: fb.authorAccountId,
                        title: fb.title.slice(0, 72),
                        summary: (fb.adminNote || fb.description || fb.title).slice(0, 180),
                        metricTag: fb.board === 'plaza' ? '团队分享' : '优化落地',
                        periodLabel: '近 14 天',
                        authorName: author,
                        timestampMs: ts,
                    });
                }
            } catch {
                // Best-effort highlight enrichment
            }
            // 4. Latest published briefing issue highlights as fallback org highlights
            const latestIssue = briefingStore.listIssues({ includeDrafts: false })[0];
            if (latestIssue) {
                for (const bh of latestIssue.highlights) {
                    highlights.push({
                        id: `brf_${bh.id}`,
                        scope: bh.contributor ? 'member' : 'all',
                        scopeKey: bh.contributor || 'all',
                        title: bh.title,
                        summary: bh.summary,
                        metricTag: bh.impactTag,
                        periodLabel: latestIssue.periodLabel,
                        authorName: bh.contributor,
                        timestampMs: latestIssue.publishedAt ?? latestIssue.updatedAt,
                    });
                }
            }

            return buildMemberUsageSummary({
                members: teamMembers.map((m) => ({
                    id: m.id,
                    displayName: m.displayName,
                    departmentId: m.department?.topDeptId ?? null,
                    departmentName: m.department?.topDeptName ?? null,
                    leaderboardRank: weeklyRanks.get(m.id) ?? null,
                })),
                events: allEvents,
                highlights,
                nowMs,
                days: opts.days,
                tzOffsetMinutes: opts.tzOffsetMinutes,
                deptId: opts.deptId ?? null,
                roleCategory: opts.roleCategory ?? null,
                accountId: opts.accountId ?? null,
                query: opts.q ?? null,
            });
        },
        checkCoreResourcesAndAlert: async (opts) => {
            const config = briefingStore.getExecutiveHome();
            return checkExecutiveCoreResourcesAndAlert(config, {
                force: opts?.force === true,
                inspectHealth: (ids) => nativeResourceHubStore.inspectCoreResourceHealth(ids),
                sendMaintainerAlert: async ({ maintainerAccountId, issues }) => {
                    const summaryLines = issues.map((it) =>
                        `- **${it.name || it.id}**：${it.detail || it.status}${it.url ? `（${it.url}）` : ''}`,
                    );
                    const title = `高管首页核心资源巡检告警（${issues.length} 项待补齐）`;
                    const bodyText = [
                        `### ${title}`,
                        '检测到高管首页默认必展的核心资源出现缺失、归档或无法访问情况，请尽快补齐或恢复链接：',
                        summaryLines.join('\n'),
                        origin ? `[前往资源中心处理](${origin.replace(/\/+$/, '')}/resources)` : '',
                    ].filter(Boolean).join('\n\n');

                    let delivered = false;
                    // 1. Always push into maintainer's Yulor Message Box inbox.
                    try {
                        notificationInboxStore.appendMany([{
                            accountId: maintainerAccountId,
                            kind: 'resource_hub_topic',
                            title,
                            body: issues.map((it) => `${it.name || it.id}：${it.detail || it.status}`).join('；').slice(0, 260),
                            target: { type: 'resource_hub' },
                        }]);
                        notifyInboxChanged([maintainerAccountId]);
                        delivered = true;
                    } catch {
                        // Best-effort inbox notification.
                    }

                    // 2. Send DingTalk DM to maintainer when company bot is active and maintainer is bound.
                    const runtime = resolveDingtalkRuntime();
                    const creds = runtime.botActive ? runtime.credentials : null;
                    if (creds?.corpId) {
                        const binding = await db.lmcDingtalkBinding.findFirst({
                            where: { accountId: maintainerAccountId, corpId: creds.corpId, offboardedAt: null },
                            select: { userId: true },
                        }).catch(() => null);
                        if (binding?.userId) {
                            const dmRes = await sendProactiveDmMessage(
                                {
                                    fetch: fetch as unknown as FetchLike,
                                    getAppToken: () => dingtalkClientFor(creds).getAppToken(),
                                    onFailure: (detail) => logDingtalkDmFailure('core-resource-alert', detail),
                                },
                                {
                                    robotCode: creds.appKey,
                                    userId: binding.userId,
                                    msgKey: 'sampleMarkdown',
                                    msgParam: { title, text: bodyText },
                                },
                            ).catch(() => ({ ok: false as const }));
                            if (dmRes.ok) delivered = true;
                        }
                    }
                    return delivered;
                },
            });
        },
        dingtalkDm: {
            isAvailable: () => {
                const runtime = resolveDingtalkRuntime();
                return Boolean(multiAccountEnabled() && dingtalk.active() && runtime.botActive && runtime.credentials);
            },
            listTargets: async () => {
                const runtime = resolveDingtalkRuntime();
                const creds = runtime.botActive ? runtime.credentials : null;
                if (!creds?.corpId) return [];
                const bindings = await db.lmcDingtalkBinding.findMany({
                    where: { corpId: creds.corpId, offboardedAt: null },
                    orderBy: { createdAt: 'asc' },
                    select: {
                        userId: true,
                        account: {
                            select: { id: true, role: true, enabled: true, username: true, firstName: true, lastName: true },
                        },
                    },
                    take: 1000,
                });
                const activeRows = bindings.filter((b) => {
                    const acct = b.account;
                    if (!acct || !acct.enabled || !b.userId) return false;
                    const role = (multiAccountEnabled() ? acct.role : 'admin') as AccountRole;
                    return role === 'admin' || !memberPolicyStore.isApprovalPending(acct.id);
                });
                const depts = await resolveAccountDepartments(activeRows.map((r) => r.account.id)).catch(() => null);
                return activeRows.map((row) => {
                    const acct = row.account;
                    const role = (multiAccountEnabled() ? acct.role : 'admin') as AccountRole;
                    const full = [acct.firstName, acct.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
                    const displayName = memberPolicyStore.getAdminNote(acct.id)?.trim() || full || acct.username?.trim() || acct.id.slice(0, 8);
                    return {
                        accountId: acct.id,
                        displayName,
                        department: depts?.get(acct.id)?.topDeptName ?? null,
                        dingtalkUserId: row.userId,
                        isExecutive: role === 'admin' || role === 'executive' || memberPolicyStore.getExecutiveBriefing(acct.id),
                    };
                });
            },
            uploadImage: async (input) => {
                const runtime = resolveDingtalkRuntime();
                const creds = runtime.botActive ? runtime.credentials : null;
                if (!creds) return { ok: false, code: 'bot_unavailable' };
                const res = await uploadDingtalkRobotMedia(
                    {
                        fetch: fetch as unknown as DingtalkMediaFetchLike,
                        getAppToken: () => dingtalkClientFor(creds).getAppToken(),
                    },
                    {
                        type: 'image',
                        fileName: input.fileName,
                        mimeType: input.mimeType,
                        bytes: input.bytes,
                    },
                );
                return res.ok ? { ok: true, mediaId: res.mediaId } : { ok: false, code: res.code };
            },
            sendMarkdown: async (input) => {
                const runtime = resolveDingtalkRuntime();
                const creds = runtime.botActive ? runtime.credentials : null;
                if (!creds) return { ok: false, stage: 'invalid', code: 'bot_unavailable' };
                return sendProactiveDmMessage(
                    {
                        fetch: fetch as unknown as FetchLike,
                        getAppToken: () => dingtalkClientFor(creds).getAppToken(),
                        onFailure: (detail) => logDingtalkDmFailure('briefing-dm', detail),
                    },
                    {
                        robotCode: creds.appKey,
                        userId: input.userId,
                        msgKey: 'sampleMarkdown',
                        msgParam: { title: input.title, text: input.text },
                    },
                );
            },
        },
        audit: async (entry) => {
            await db.lmcAccessAudit.create({
                data: {
                    actorId: entry.actorId,
                    targetId: entry.targetId,
                    kind: 'briefing',
                    action: entry.action,
                    ...(entry.after ? { after: entry.after as Prisma.InputJsonValue } : {}),
                },
            });
        },
    });
    if (process.env.VITEST !== 'true' && process.env.NODE_ENV !== 'test') {
        const executiveStabilitySampler = startExecutiveStabilitySampler({
            getConfig: () => briefingStore.getExecutiveHome(),
            loadLiveMachines: async () => {
                const now = Date.now();
                const nodes = await loadClusterNodes({ reconcileStale: false }).catch(() => []);
                return nodes.map((node) => ({
                    machineId: node.machineId,
                    active: node.active === true,
                    cpuPercent: typeof node.cpu?.usagePct === 'number' ? node.cpu.usagePct : null,
                    ramPercent: node.memory && node.memory.totalBytes > 0
                        ? ((node.memory.totalBytes - node.memory.availableBytes) / node.memory.totalBytes) * 100
                        : null,
                    diskPercent: null,
                    checkedAt: now,
                }));
            },
            loadGatewayHealth: async () => {
                const health = await collectControlPlaneServerHealth({
                    pingDatabase: async () => { await db.$queryRaw`SELECT 1`; },
                }).catch(() => null);
                if (!health) return null;
                return {
                    cpuPercent: Math.min(100, health.cpu.loadPct),
                    ramPercent: Math.max(0, Math.min(100, Math.round(100 - health.memory.availablePct))),
                    ok: health.database.ok && health.status !== 'tight',
                    checkedAt: health.capturedAt,
                };
            },
        });
        app.addHook('onClose', async () => {
            await executiveStabilitySampler.stop();
        });
    }
    const callMachineHostNetworkRpc = async (
        actorUserId: string,
        machineId: string,
        payload: Record<string, unknown>,
        timeoutMs = 20_000,
    ) => {
        const machine = await db.machine.findUnique({ where: { id: machineId } });
        if (!machine) {
            throw new AccessError(404, 'machine_not_found', '找不到该宿主机');
        }
        if (!machine.dataEncryptionKey) {
            throw new AccessError(409, 'legacy_machine', '该宿主机密钥版本较旧，请升级 Agent 并重新配对');
        }
        let target;
        try {
            target = await sharedMachineTarget(machine.accountId, machineId);
        } catch (error) {
            if (error instanceof AccessError) {
                throw new AccessError(
                    503,
                    'machine_offline',
                    '宿主机当前离线或 Agent 未连接，可使用下方离线一键脚本配置',
                );
            }
            throw error;
        }
        const params = await db.$transaction((tx) =>
            lmcAuth.withResourceKey(
                tx,
                { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                (key) => encryptResourceJson(key, { ...payload, actorUserId }),
            ),
        );
        let raw: unknown;
        try {
            raw = await target.timeout(timeoutMs).emitWithAck('rpc-request', {
                method: `${machineId}:host-network-env`,
                params,
            });
        } catch {
            throw new AccessError(504, 'host_network_rpc_timeout', '宿主机响应超时，请确认设备在线后重试或使用离线脚本');
        }
        if (typeof raw !== 'string') {
            throw new AccessError(
                409,
                'agent_upgrade_required',
                '该宿主机 Agent 版本较旧，暂不支持在线风控体检与下发，请先升级 Agent 或使用离线脚本',
            );
        }
        const response = (await db.$transaction((tx) =>
            lmcAuth.withResourceKey(
                tx,
                { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                (key) => decryptResourceJson(key, raw),
            ),
        )) as Record<string, unknown> | null;
        if (!response || typeof response !== 'object') {
            throw new AccessError(502, 'host_network_rpc_invalid', '宿主机返回了无效的网络环境响应');
        }
        if (typeof response.error === 'string' && response.ok !== true) {
            const isOldAgent =
                response.error.includes('not found')
                || response.error.includes('Unsupported')
                || response.error.includes('RPC method not available');
            throw new AccessError(
                409,
                isOldAgent ? 'agent_upgrade_required' : 'host_network_rpc_error',
                isOldAgent
                    ? '该宿主机 Agent 版本较旧，暂不支持在线风控体检与下发，请先升级 Agent 或使用离线脚本'
                    : response.error,
            );
        }
        return response;
    };
    registerHostNetworkRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: loadHostAccount,
        callMachineHostNetworkRpc,
        onAudit: async (actorId, action, detail) => {
            try {
                await db.lmcAccessAudit.create({
                    data: {
                        actorId,
                        targetId: typeof detail?.machineId === 'string' ? detail.machineId : 'host-network',
                        kind: typeof detail?.machineId === 'string' ? 'machine' : 'host_network',
                        action,
                        after: (detail ?? {}) as unknown as Prisma.InputJsonValue,
                    },
                });
            } catch {
                // Best-effort audit record; never fail host network operations.
            }
        },
    });
    registerTrafficEgressRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: loadHostAccount,
        listAccessibleMachineIds: async (userId: string) => {
            const [owned, policies] = await Promise.all([
                db.machine.findMany({ where: { accountId: userId }, select: { id: true } }),
                db.lmcResourcePolicy.findMany({
                    where: { kind: 'machine' },
                    select: {
                        resourceId: true,
                        grants: { where: { accountId: userId }, select: { actions: true } },
                    },
                }),
            ]);
            const ids = new Set<string>(owned.map((m) => m.id));
            for (const pol of policies) {
                if (pol.grants.some((g) => Array.isArray(g.actions) && (g.actions as string[]).includes('read'))) {
                    ids.add(pol.resourceId);
                }
            }
            return ids;
        },
        findMachine: async (machineId: string) =>
            db.machine.findUnique({ where: { id: machineId }, select: { id: true, accountId: true } }),
        callMachineHostNetworkRpc,
        onAudit: async (actorId, action, detail) => {
            try {
                await db.lmcAccessAudit.create({
                    data: {
                        actorId,
                        targetId: typeof detail?.machineId === 'string'
                            ? detail.machineId
                            : typeof detail?.egressId === 'string'
                                ? detail.egressId
                                : 'traffic-egress',
                        kind: typeof detail?.machineId === 'string' ? 'machine' : 'traffic_egress',
                        action,
                        after: (detail ?? {}) as unknown as Prisma.InputJsonValue,
                    },
                });
            } catch {
                // Best-effort audit record; never fail traffic egress operations.
            }
        },
    });
    registerMigrationBundleRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: loadHostAccount,
    });
    registerBotTriggerRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return {
                id: acct.id,
                role: multiAccountEnabled() ? acct.role : 'admin',
                enabled: acct.enabled,
            };
        },
        dispatchTrigger: async ({ trigger, prompt, event }) => {
            const machine = await db.machine.findUnique({ where: { id: trigger.machineId } });
            if (!machine) return { ok: false, error: '目标宿主机不存在' };
            if (!machine.dataEncryptionKey) return { ok: false, error: '目标宿主机密钥版本较旧' };
            let target;
            try {
                target = await sharedMachineTarget(machine.accountId, trigger.machineId);
            } catch {
                return { ok: false, error: '目标宿主机当前离线或 Agent 未连接' };
            }
            const title = `【${trigger.provider}】${event.title}`.slice(0, 80);
            const payload = {
                directory: trigger.directory,
                agent: trigger.agent,
                ...(trigger.model ? { modelMode: trigger.model } : {}),
                ...(trigger.effort ? { effortLevel: trigger.effort } : {}),
                useWorktree: trigger.useWorktree,
                title,
                // Webhook content is attacker-influenced: frame it as untrusted data and never let it
                // start a session with more than the default permission mode.
                prompt: frameExternalWebhookPrompt(prompt, event),
                permissionMode: WEBHOOK_DISPATCH_PERMISSION_MODE,
                triggerId: trigger.id,
                triggerName: trigger.name,
            };
            const encryptedParams = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => encryptResourceJson(key, payload),
                ),
            );
            let raw: unknown;
            try {
                raw = await target.timeout(45_000).emitWithAck('rpc-request', {
                    method: `${trigger.machineId}:bot-trigger-dispatch`,
                    params: encryptedParams,
                });
            } catch {
                return { ok: false, error: '目标宿主机派发超时' };
            }
            if (typeof raw !== 'string') {
                return { ok: false, error: '目标宿主机 Agent 版本较旧，暂不支持 Webhook 自动派发' };
            }
            const decoded = (await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => decryptResourceJson(key, raw),
                ),
            )) as { ok?: boolean; sessionId?: string; error?: string } | null;
            if (!decoded || decoded.ok !== true) {
                return { ok: false, error: decoded?.error || '宿主机未返回有效会话结果' };
            }
            return { ok: true, sessionId: decoded.sessionId };
        },
        onAudit: async (actorId, action, detail) => {
            try {
                await db.lmcAccessAudit.create({
                    data: {
                        actorId,
                        targetId: typeof detail?.triggerId === 'string' ? detail.triggerId : 'bot-triggers',
                        kind: 'account',
                        action,
                        after: (detail ?? {}) as unknown as Prisma.InputJsonValue,
                    },
                });
            } catch {
                // Best-effort audit record
            }
        },
    });
    registerOrchestrationSpawnRoutes(app, {
        spawnSpecialistChild: async (scope, accountId, input) => {
            const { spec, run } = await requireLeadRun(scope, accountId);
            if (scope.specialistChildWorker || (sharedLeadAudience(spec.audience) && input.machine !== spec.execution.machineId)) {
                throw new AccessError(403, 'child_machine_forbidden', '直属执行节点仅可使用当前专员绑定的集群设备');
            }
            const effort = SPECIALIST_EFFORTS.find(value => value === input.effort);
            const childPermissionMode = resolveChildPermissionMode(
                run.executionSnapshot!.permissionMode,
                spec.execution.permissionMode,
                input.permissionMode,
            );
            if (!effort || !/^[\w-]{1,191}$/.test(input.machine) || input.worktreeBranch
                || (input.isolation === 'worktree' && !spec.execution.useWorktree)
                || !childPermissionMode) {
                throw new AccessError(400, 'invalid_child_options', '请使用设备 ID、支持的思考等级和受限权限模式');
            }
            // Never forward caller-supplied directories, native identities, or unverified credentials.
            const execution = {
                ...spec.execution, machineId: input.machine, agent: input.agent, model: input.model, effort,
                permissionMode: childPermissionMode,
                allowedMarketplaceItemIds: run.executionSnapshot!.allowedMarketplaceItemIds,
                allowChildWorkers: false,
            };
            await requireSpecialistChildEngine(spec, run, execution, specialistRunner.availableEngines);
            const result = await specialistRunner.dispatchSpecialistSession({
                specialist: { ...spec, execution }, run, title: input.title, prompt: '', parentScope: scope,
            });
            if (!result.ok) throw new AccessError(409, 'child_spawn_failed', result.error);
            return { type: 'success', sessionId: result.sessionId, machineId: input.machine,
                machineName: input.machine, resumed: false, directory: result.directory ?? execution.directory };
        },
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, enabled: true, role: true } });
            return acct ? { id: acct.id, enabled: acct.enabled, role: acct.role } : null;
        },
        loadHubSession: async (actorId: string, hubSessionId: string) => {
            const session = await db.session.findFirst({
                where: { id: hubSessionId, accountId: actorId },
                select: { id: true, metadata: true, dataEncryptionKey: true },
            });
            if (!session) return null;
            if (!session.dataEncryptionKey) {
                return { id: session.id, role: 'none' };
            }
            const meta = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: actorId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => decryptResourceJson(key, session.metadata),
                ),
            ) as Record<string, unknown> | null;
            const orch = meta?.orchestration as { role?: unknown } | undefined;
            const role = orch?.role === 'worker' ? 'worker' : orch?.role === 'hub' ? 'hub' : 'none';
            const sharedLaunch = meta?.sharedLaunch as { project?: unknown } | undefined;
            const sharedProject = typeof sharedLaunch?.project === 'string' && sharedLaunch.project.trim()
                ? sharedLaunch.project.trim()
                : undefined;
            return { id: session.id, role, ...(sharedProject ? { sharedProject } : {}) };
        },
        resolveTargetMachine: async (actorId, actorKind, wantedMachine, agent) => {
            const wanted = wantedMachine.trim();
            const wantedLower = wanted.toLowerCase();
            const pickFromMatches = (matches: ResolvedTargetMachine[], rpcMethod: string): Promise<ResolvedTargetMachine | null> =>
                pickTargetMachineFromMatches(wanted, matches, (m) => hasOnlineMachineRpc(m.ownerId, m.machineId, rpcMethod));

            // 1. Owner's own machines (never accessible to confined member session tokens)
            if (actorKind !== 'session') {
                const ownMachines = await db.machine.findMany({
                    where: { accountId: actorId, active: true },
                    select: { id: true, accountId: true, metadata: true, dataEncryptionKey: true },
                });
                const exact = ownMachines.find((m) => m.id === wanted);
                if (exact) {
                    const label = await decryptMachineLabel(exact.accountId, exact.dataEncryptionKey, exact.metadata);
                    return {
                        kind: 'owner',
                        machineId: exact.id,
                        machineName: label.displayName || label.host || exact.id,
                        ownerId: exact.accountId,
                        hasEncryptionKey: Boolean(exact.dataEncryptionKey),
                    };
                }
                const namedMatches: ResolvedTargetMachine[] = [];
                for (const m of ownMachines) {
                    const label = await decryptMachineLabel(m.accountId, m.dataEncryptionKey, m.metadata);
                    if (
                        (label.displayName && label.displayName.toLowerCase() === wantedLower)
                        || (label.host && label.host.toLowerCase() === wantedLower)
                    ) {
                        namedMatches.push({
                            kind: 'owner',
                            machineId: m.id,
                            machineName: label.displayName || label.host || m.id,
                            ownerId: m.accountId,
                            hasEncryptionKey: Boolean(m.dataEncryptionKey),
                        });
                    }
                }
                const resolvedOwn = await pickFromMatches(namedMatches, 'spawn-happy-session');
                if (resolvedOwn) return resolvedOwn;
            }

            // 2. Shared machines (explicit grants + authorized cluster pool machines) where actor has live execution permission
            if (multiAccountEnabled()) {
                const [actorAccount, grants] = await Promise.all([
                    db.account.findUnique({ where: { id: actorId }, select: { id: true, enabled: true, role: true } }),
                    db.lmcResourceGrant.findMany({
                        where: { accountId: actorId, policy: { kind: 'machine' } },
                        include: { policy: true },
                    }),
                ]);
                const isRegularMember = actorAccount?.role === 'member';
                const grantOwnerByMachineId = new Map<string, string>();
                const clusterReadableIds = new Set<string>();
                const executableIds = new Set<string>();
                for (const g of grants) {
                    const actions = Array.isArray(g.actions) ? g.actions.filter((a): a is string => typeof a === 'string') : [];
                    if (actions.includes('read')) grantOwnerByMachineId.set(g.policy.resourceId, g.policy.ownerAccountId);
                    if (canExecuteMachine(actions) && canExecuteMachineEngine(actions, agent)) {
                        executableIds.add(g.policy.resourceId);
                    }
                }
                if (actorAccount?.enabled) {
                    const clusterIds = clusterStore.listClusterMachineIds();
                    if (clusterIds.length > 0) {
                        const clusterMachines = await db.machine.findMany({
                            where: { id: { in: clusterIds }, accountId: { not: actorId } },
                            select: { id: true, accountId: true, dataEncryptionKey: true },
                        });
                        const actorPool = await resolveAccountClusterPoolAccess(actorAccount.id, actorAccount.role)
                            .then((poolAccess) => ({ poolAccess }), () => null);
                        for (const cm of actorPool ? clusterMachines : []) {
                            if (!cm.dataEncryptionKey) continue;
                            const engines = await db.$transaction((tx) => resolveClusterMachineEngines(tx, actorAccount, cm, actorPool!)).catch(() => null);
                            if (engines && engines.length > 0) {
                                clusterReadableIds.add(cm.id);
                                if (engines.includes(agent)) executableIds.add(cm.id);
                            }
                        }
                    }
                }
                const candidateIds = Array.from(executableIds);
                if (candidateIds.length > 0) {
                    let memberLabelById: Map<string, string> | null = null;
                    if (isRegularMember) {
                        const allCandidateReadableIds = Array.from(new Set([
                            ...grantOwnerByMachineId.keys(),
                            ...clusterReadableIds,
                        ]));
                        const readableRows = allCandidateReadableIds.length > 0
                            ? await db.machine.findMany({
                                where: { id: { in: allCandidateReadableIds } },
                                select: { id: true, accountId: true, dataEncryptionKey: true },
                            })
                            : [];
                        const listableIds = filterListableSharedMachineIds({
                            grantOwnerByMachineId,
                            clusterReadableIds,
                            machines: readableRows,
                        });
                        memberLabelById = buildMemberCloudNodeLabelMap(listableIds);
                    }
                    const sharedMachines = await db.machine.findMany({
                        where: { id: { in: candidateIds }, active: true },
                        select: { id: true, accountId: true, metadata: true, dataEncryptionKey: true },
                    });
                    const exact = sharedMachines.find((m) => m.id === wanted);
                    if (exact) {
                        const label = isRegularMember
                            ? { displayName: memberLabelById?.get(exact.id) ?? '云端节点', host: '' }
                            : await decryptMachineLabel(exact.accountId, exact.dataEncryptionKey, exact.metadata);
                        return {
                            kind: 'shared',
                            machineId: exact.id,
                            machineName: label.displayName || label.host || exact.id,
                            ownerId: exact.accountId,
                            hasEncryptionKey: Boolean(exact.dataEncryptionKey),
                        };
                    }
                    const namedMatches: ResolvedTargetMachine[] = [];
                    for (const m of sharedMachines) {
                        if (isRegularMember) {
                            const opaqueLabel = memberLabelById?.get(m.id) ?? '';
                            if (opaqueLabel && opaqueLabel.toLowerCase() === wantedLower) {
                                namedMatches.push({
                                    kind: 'shared',
                                    machineId: m.id,
                                    machineName: opaqueLabel,
                                    ownerId: m.accountId,
                                    hasEncryptionKey: Boolean(m.dataEncryptionKey),
                                });
                            }
                            continue;
                        }
                        const label = await decryptMachineLabel(m.accountId, m.dataEncryptionKey, m.metadata);
                        if (
                            (label.displayName && label.displayName.toLowerCase() === wantedLower)
                            || (label.host && label.host.toLowerCase() === wantedLower)
                        ) {
                            namedMatches.push({
                                kind: 'shared',
                                machineId: m.id,
                                machineName: label.displayName || label.host || m.id,
                                ownerId: m.accountId,
                                hasEncryptionKey: Boolean(m.dataEncryptionKey),
                            });
                        }
                    }
                    const resolvedShared = await pickFromMatches(namedMatches, 'shared-runtime');
                    if (resolvedShared) return resolvedShared;
                }
            }
            return null;
        },
        checkResumeSession: async (actorId: string, resumeSessionId: string) => {
            const session = await db.session.findFirst({
                where: { id: resumeSessionId, accountId: actorId },
                select: { id: true, metadata: true, dataEncryptionKey: true },
            });
            if (!session) return { exists: false };
            if (!session.dataEncryptionKey) return { exists: true };
            try {
                const meta = await db.$transaction((tx) =>
                    lmcAuth.withResourceKey(
                        tx,
                        { accountId: actorId, ownerKey: session.dataEncryptionKey!, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, session.metadata),
                    ),
                ) as Record<string, unknown> | null;
                const orch = meta?.orchestration as { role?: unknown; hub?: { sessionId?: unknown } } | undefined;
                const workerHubSessionId = orch?.role === 'worker' && typeof orch?.hub?.sessionId === 'string'
                    ? orch.hub.sessionId
                    : undefined;
                return {
                    exists: true,
                    machineId: typeof meta?.machineId === 'string' ? meta.machineId : undefined,
                    isSharedDevice: meta?.sharedDevice === true,
                    ...(workerHubSessionId ? { workerHubSessionId } : {}),
                };
            } catch {
                return { exists: true };
            }
        },
        callOwnerMachineRpc: async (ownerId, machineId, method, payload, timeoutMs) => {
            const machine = await db.machine.findUnique({
                where: { id: machineId },
                select: { id: true, accountId: true, dataEncryptionKey: true },
            });
            if (!machine || machine.accountId !== ownerId) {
                throw new AccessError(404, 'machine_not_found', '目标设备不存在或归属不匹配');
            }
            if (!machine.dataEncryptionKey) {
                throw new AccessError(409, 'account_key_unavailable', '目标设备密钥版本不支持服务端直连拉起');
            }
            const target = await ownerMachineRpcTarget(ownerId, machineId, method);
            const params = await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: ownerId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => encryptResourceJson(key, payload),
                ),
            );
            let raw: unknown;
            try {
                raw = await target.timeout(timeoutMs).emitWithAck('rpc-request', {
                    method: `${machineId}:${method}`,
                    params,
                });
            } catch {
                throw new AccessError(504, 'rpc_timeout', '目标设备响应超时，请确认设备在线后重试');
            }
            if (typeof raw !== 'string') {
                throw new AccessError(502, 'rpc_invalid_response', '目标设备返回了无效的 RPC 响应');
            }
            return (await db.$transaction((tx) =>
                lmcAuth.withResourceKey(
                    tx,
                    { accountId: ownerId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => decryptResourceJson(key, raw),
                ),
            )) as Record<string, unknown> | null;
        },
        createSharedWorker: (input) => createAndDispatchSharedWorkerRun(input),
        resumeSharedWorker: (input) => resumeSharedWorkerRun(input),
    });
    if (!origin.startsWith('https:') && !['127.0.0.1','localhost','[::1]'].includes(new URL(origin).hostname)) throw new Error('Public LMC origin requires HTTPS');
    registerLmcIdentityRoute(app, {publicOrigin: origin, verifyToken: token => lmcAuth.verifyToken(token),
        findAccount: id => db.account.findUnique({where: {id}, select: {id: true, username: true}})});
    registerInternalIdentityRoutes(app, {
        publicOrigin: origin,
        findLogin: hash => db.lmcLogin.findUnique({
            where: {hash}, select: {kind: true, expiresAt: true, account: {select: {id: true, username: true, enabled: true}}}}),
        isBlocked: accountId => isPendingApprovalBlocked(accountId, async id => (await db.account.findUnique({ where: { id }, select: { role: true } }))?.role ?? null),
    });
    registerHostPoolPeersRoute(app);
    const cookie=(token:string,maxAge:number)=>`lmc_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${origin.startsWith('https:')?'; Secure':''}`;
    // DingTalk sign-in: off unless an admin switches it on with complete credentials.
    let stopPersonalBot = (_accountId: string) => {};
    const onAccountSuspended = (accountId: string) => {
        authRevocations.emit('user', accountId);
        stopPersonalBot(accountId);
    };
    const dingtalk = createDingtalkService({
        repo: prismaDingtalkRepo,
        runtime: resolveDingtalkRuntime,
        clientFor: dingtalkClientFor,
        origin,
        onSuspended: onAccountSuspended,
        isApprovalPending: (accountId: string) => memberPolicyStore.isApprovalPending(accountId),
        onPendingProvisioned: (accountId: string) => { void notifyAdminsOfPendingMember('dingtalk', accountId); },
        tryAutoApproveByDepartment: async ({ accountId, corpId, displayName, deptIds, client }) => {
            const store = prismaDepartmentStore();
            const deptMap = await resolveAccountDepartments([accountId], store);
            const primaryDept = deptMap.get(accountId) ?? null;
            const nonRootDeptIds = Array.from(new Set((deptIds ?? []).filter((id) => id !== '1')));
            if (nonRootDeptIds.length > 1) {
                if (!client || nonRootDeptIds.length > 10) {
                    return { approved: false, reason: 'ambiguous_departments' };
                }
                const allDeptInfos: AccountDepartmentInfo[] = [];
                const cache = createDepartmentSyncCache();
                for (const deptId of nonRootDeptIds) {
                    const resolved = await resolveDepartmentFromDeptIds({ client, corpId, deptIds: [deptId], store, cache });
                    if (!resolved) return { approved: false, reason: 'department_unknown' };
                    allDeptInfos.push(resolved);
                }
                return accountsService.autoApprovePendingMemberByDepartment({
                    accountId,
                    deptInfo: primaryDept,
                    allDeptInfos,
                    displayName,
                });
            }
            return accountsService.autoApprovePendingMemberByDepartment({
                accountId,
                deptInfo: primaryDept,
                displayName,
            });
        },
        syncDepartment: (input) => syncMemberDepartment({ ...input, store: prismaDepartmentStore() }),
        syncDepartmentTree: (input) => syncAllDingtalkDepartments({ ...input, store: prismaDepartmentStore() }),
        botAccess: (accountId: string, role: AccountRole) => resolveDingtalkBotAccess(role, memberPolicyStore.getDingtalkBotAccess(accountId)),
        log: (message: string) => console.log(message),
    });
    // DingTalk robot (Stream Mode): off unless sign-in is active and an admin switches the robot on.
    const dingtalkBotBackend = createDingtalkBotBackend({
        listStaff: async (accountId, role, group) => {
            if (group) return specialistStore.listSpecialists().filter(s => s.triggers.manualEnabled && isGroupPublicSpecialist(s))
                .map(s => s.name + ' · ' + s.role + '\n召唤示例：@Yulor 找' + s.name + ' ' + s.duty).join('\n\n');
            const audienceCtx = role === 'admin' ? null : await loadAccountAudienceContext(accountId).catch(() => null);
            return specialistStore.listLiveReadingRoomSpecialists(Date.now(), { accountId, role, audienceCtx }, true)
                .filter(s => s.triggers.manual).map(s => [
                    'NO.' + String(s.badgeNumber).padStart(4, '0') + ' ' + s.name + ' · ' + s.role + ' · ' + s.status,
                    '召唤示例：@' + s.name + ' ' + (s.samplePrompt || s.duty),
                ].join('\n')).join('\n\n');
        },
        client: () => {
            const credentials = resolveDingtalkRuntime().credentials;
            return credentials ? dingtalkClientFor(credentials) : null;
        },
        corpId: () => resolveDingtalkRuntime().credentials?.corpId ?? null,
        onSuspended: onAccountSuspended,
    });
    const sendReviewCards = async (ids: string[], descriptor: ApprovalCardDescriptor, link: string) => {
        const bindings = await db.lmcDingtalkBinding.findMany({
            where: { accountId: { in: [...new Set(ids)] }, offboardedAt: null },
            select: { accountId: true, userId: true },
        });
        await Promise.allSettled(bindings.map(async ({ accountId, userId }) => {
            if (!userId || (descriptor.isPending && !descriptor.isPending())) return;
            const sent = await dingtalkApprovalCards.deliverCard({ accountId, staffId: userId, descriptor }).catch(() => false);
            if (sent) return;
            const channel = await approvalChannel(accountId, userId);
            if (!channel || (descriptor.isPending && !descriptor.isPending())) return;
            await sendProactiveDmMarkdown({
                fetch: fetch as unknown as FetchLike, getAppToken: channel.getAppToken,
                onFailure: detail => logDingtalkDmFailure('review-fallback', detail),
            }, { robotCode: channel.robotCode, userId, title: descriptor.title, text: descriptor.body + '\n\n' + link });
        }));
    };
    const onGroupAllowlistRequest = async (request: DingtalkGroupAllowlistRequest): Promise<void> => {
        if (!multiAccountEnabled()) return;
        const owner = request.ownerAccountId;
        const isPending = dingtalkApprovalCards.reserveGroupRequest(dingtalkGroupTargetKey(owner, request.conversationId));
        if (!isPending) return;
        let ownerName = owner ? memberPolicyStore.getAdminNote(owner)?.trim() : null;
        if (owner && !ownerName) {
            const account = await db.account.findUnique({
                where: { id: owner }, select: { username: true, firstName: true, lastName: true },
            }).catch(() => null);
            ownerName = [account?.firstName, account?.lastName].filter(Boolean).join(' ').trim() || account?.username;
        }
        await notifyDingtalkGroupAllowlistRequest(createUnifiedNotifierDeps(), { ...request, ownerName, isPending });
    };
    const dingtalkBot = createDingtalkBotBridge({
        runtime: resolveDingtalkRuntime,
        onGroupAllowlistRequest,
        backend: { ...dingtalkBotBackend, runControl: () => runControl },
        fetch: fetch as unknown as FetchLike,
        origin,
        onGroupTitleSeen: (conversationId, title) => {
            rememberDingtalkAllowedGroupName(conversationId, title);
        },
        onApprovalCardCallback: (payload) => dingtalkApprovalCards.handleCallback(payload, { botScope: 'company' }),
        log: (message: string) => console.log(message),
    });
    const listFeedbackAdminIds = async (): Promise<string[]> => {
        if (!multiAccountEnabled()) {
            const rows = await db.account.findMany({ where: { enabled: true }, select: { id: true }, take: 10 });
            return rows.map((row) => row.id);
        }
        const rows = await db.account.findMany({
            where: { enabled: true, role: { in: ['admin', 'co_admin'] } },
            select: { id: true },
            take: 50,
        });
        return rows.filter((row) => !memberPolicyStore.isApprovalPending(row.id)).map((row) => row.id);
    };
    registerFeedbackRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccountRole: async (userId: string) => {
            const acct = await db.account.findUnique({ where: { id: userId }, select: { id: true, role: true, enabled: true } });
            if (!acct) return null;
            return { id: acct.id, role: multiAccountEnabled() ? acct.role : 'admin', enabled: acct.enabled };
        },
        listMembers: async () => {
            const rows = (await db.account.findMany({ where: withHumanAccountWhere({ enabled: true }), select: { id: true, username: true }, orderBy: { createdAt: 'asc' } })).filter((acct) => !memberPolicyStore.isApprovalPending(acct.id));
            const departments = await resolveAccountDepartments(rows.map((acct) => acct.id)).catch(() => null);
            return rows.map((acct) => ({ id: acct.id, displayName: memberPolicyStore.getAdminNote(acct.id)?.trim() || acct.username?.trim() || acct.id.slice(0, 8), department: departments?.get(acct.id) ? { topDeptName: departments.get(acct.id)!.topDeptName } : null }));
        },
        onCreated: async (item) => {
            if (item.board !== 'feedback') return;
            await notifyNewProductFeedback(createUnifiedNotifierDeps(), {
                authorAccountId: item.authorAccountId,
                category: item.category as 'ux' | 'bug' | 'feature' | 'other',
                title: item.title,
                description: item.description,
                authorName: item.authorName,
                authorDepartment: item.authorDepartment,
                attachmentCount: item.attachments.length,
            });
        },
        onTriaged: async ({ actorAccountId, item }) => {
            await notifyFeedbackProgress(createUnifiedNotifierDeps(), {
                actorAccountId,
                authorAccountId: item.authorAccountId,
                itemId: item.id,
                title: item.title,
                kind: 'status',
                status: item.status,
                fixedInVersion: item.fixedInVersion,
                noteOrComment: item.adminNote,
            });
        },
        onOfficialComment: async ({ actorAccountId, item, commentBody }) => {
            await notifyFeedbackProgress(createUnifiedNotifierDeps(), {
                actorAccountId,
                authorAccountId: item.authorAccountId,
                itemId: item.id,
                title: item.title,
                kind: 'official_comment',
                status: item.status,
                noteOrComment: commentBody,
            });
        },
        onCommentReply: async ({ actorAccountId, actorName, actorDepartment, item, commentBody, replyToAuthorAccountId }) => {
            await notifyCommunityPostReply(createUnifiedNotifierDeps(), {
                board: item.board,
                actorAccountId,
                actorName,
                actorDepartment,
                authorAccountId: item.authorAccountId,
                replyToAuthorAccountId,
                itemId: item.id,
                title: item.title,
                commentBody,
            });
        },
        onFeatured: async ({ actorAccountId, item }) => {
            await notifyCommunityPostFeatured(createUnifiedNotifierDeps(), {
                actorAccountId,
                authorAccountId: item.authorAccountId,
                itemId: item.id,
                title: item.title,
            });
        },
        onMutated: async () => {
            try {
                const adminIds = await listFeedbackAdminIds();
                if (adminIds.length > 0) notifyAccountAccessChanged(adminIds);
            } catch {
                // Best-effort badge refresh only.
            }
        },
    });
    // Personal independent robots (v2.10.50): one per permitted member, on that member's own app credentials.
    const personalBots = createPersonalBotManager({
        backend: { ...dingtalkBotBackend, runControl: () => runControl },
        onGroupAllowlistRequest,
        isPermitted: async (accountId: string) => {
            const access = await personalBotAccess(accountId);
            return Boolean(access?.enabled && !access.approvalPending && access.personalBot);
        },
        appTokenFor: personalBotAppTokenFor,
        fetch: fetch as unknown as FetchLike,
        origin,
        onApprovalCardCallback: (payload, ownerAccountId) =>
            dingtalkApprovalCards.handleCallback(payload, { botScope: 'personal', personalOwnerAccountId: ownerAccountId }),
        log: (message: string) => console.log(message),
    });
    installPersonalBotManager(personalBots);
    stopPersonalBot = (accountId: string) => personalBots.stopAccount(accountId);
    registerDingtalkRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        service: dingtalk,
        bot: dingtalkBot,
        resolveByTargetKey: dingtalkApprovalCards.resolveByTargetKey,
        personalBots: {
            access: personalBotAccess,
            clearBlockedGroup: personalBots.clearBlockedGroup,
            view: (accountId: string) => personalBots.view(accountId),
            update: (accountId, patch, actorId) => personalBotStore.update(accountId, patch, actorId),
            reconcile: (accountId: string) => personalBots.reconcileAccount(accountId),
            status: (accountId: string) => personalBots.status(accountId),
            reconnect: (accountId: string) => personalBots.reconnect(accountId),
        },
        isTopDepartment: async (corpId, deptId) => (await prismaDepartmentStore().listDepartments())
            .some(row => row.corpId === corpId && row.deptId === deptId && row.parentId === '1'),
        listDepartments: () => listKnownDepartments(),
        accountRole: async (accountId: string) => {
            const account = await db.account.findUnique({ where: { id: accountId }, select: { role: true, enabled: true } });
            return account?.enabled ? account.role as AccountRole : null;
        },
        multiAccountEnabled,
        config: { view: dingtalkConfigView, update: updateDingtalkConfig },
        audit: auditDingtalk,
        sessionCookie: (token: string) => cookie(token, 30 * 86400),
    });
    const pendingResourceReviewNotifChains = new Map<string, Promise<void>>();
    registerResourceHubRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadActor: async (accountId: string, tokenKind: string, extras?: unknown) => {
            const acct = await db.account.findUnique({
                where: { id: accountId },
                select: { id: true, role: true, enabled: true, username: true, firstName: true, lastName: true },
            });
            if (!acct) return null;
            const role = (multiAccountEnabled() ? acct.role : 'admin') as AccountRole;
            const approvalPending = role !== 'admin' && memberPolicyStore.isApprovalPending(acct.id);
            const adminNote = memberPolicyStore.getAdminNote(acct.id)?.trim();
            const fullName = [acct.firstName, acct.lastName]
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .join(' ')
                .trim();
            const scope = tokenKind === 'session' ? parseRuntimeScope(extras) : null;
            const sessionId = scope?.sessionId
                ?? (extras && typeof extras === 'object' && typeof (extras as { sessionId?: unknown }).sessionId === 'string'
                    ? String((extras as { sessionId: string }).sessionId)
                    : null);
            return {
                id: acct.id,
                role,
                enabled: acct.enabled,
                approvalPending,
                displayName: adminNote || fullName || acct.username?.trim() || acct.id.slice(0, 8),
                executiveBriefing: role === 'admin' || role === 'executive' || memberPolicyStore.getExecutiveBriefing(acct.id),
                resourceHubAdmin: role === 'admin' || memberPolicyStore.getResourceHubAdmin(acct.id),
                tokenKind,
                sessionId,
                isGroupBot: scope?.botMode === 'group',
                isQuickAsk: scope?.quickAsk === true,
            };
        },
        loadAccountIdentity: loadMarketplaceAccountIdentity,
        listActiveMembers: async () => {
            const rows = await db.account.findMany({
                where: withHumanAccountWhere({ enabled: true }),
                select: { id: true, role: true, username: true, firstName: true, lastName: true },
                take: 1000,
            });
            const active = rows.filter((row) => {
                const r = (multiAccountEnabled() ? row.role : 'admin') as AccountRole;
                return r === 'admin' || !memberPolicyStore.isApprovalPending(row.id);
            });
            const depts = await resolveAccountDepartments(active.map((r) => r.id)).catch(() => null);
            return active.map((row) => {
                const r = (multiAccountEnabled() ? row.role : 'admin') as AccountRole;
                const full = [row.firstName, row.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
                return {
                    id: row.id,
                    displayName: full || row.username?.trim() || row.id.slice(0, 8),
                    department: depts?.get(row.id)?.topDeptName ?? null,
                    role: r,
                    executiveBriefing: r === 'admin' || memberPolicyStore.getExecutiveBriefing(row.id),
                    resourceHubAdmin: r === 'admin' || memberPolicyStore.getResourceHubAdmin(row.id),
                };
            });
        },
        onExecutiveFollowUp: async (input) => {
            notificationInboxStore.appendMany([{
                accountId: input.toAccountId,
                kind: 'resource_hub_followup',
                title: `${input.fromDisplayName} 交代跟进：${input.resourceName}`,
                body: input.note,
                statusBadge: '待跟进',
                target: { type: 'resource_hub', id: input.resourceId },
            }]);
            notifyInboxChanged([input.toAccountId]);
            let dingtalkDelivered = false;
            if (input.notifyDingtalk) {
                const dtRuntime = resolveDingtalkRuntime();
                const dtCreds = dtRuntime.botActive ? dtRuntime.credentials : null;
                if (dtCreds) {
                    const binding = await db.lmcDingtalkBinding.findUnique({
                        where: { accountId: input.toAccountId },
                        select: { corpId: true, userId: true, offboardedAt: true },
                    }).catch(() => null);
                    if (binding && !binding.offboardedAt && binding.corpId === dtCreds.corpId && binding.userId) {
                        const targetUrl = input.resourceUrl.startsWith('/') ? `${origin}${input.resourceUrl}` : input.resourceUrl;
                        dingtalkDelivered = await sendProactiveDmMarkdown(
                            {
                                fetch: fetch as unknown as FetchLike,
                                getAppToken: () => dingtalkClientFor(dtCreds).getAppToken(),
                                onFailure: (detail) => logDingtalkDmFailure('resource-hub-followup', detail),
                            },
                            {
                                robotCode: dtCreds.appKey,
                                userId: binding.userId,
                                title: `${input.fromDisplayName} 交代跟进`,
                                text: `**${input.fromDisplayName}** 在决策台对报告 **${input.resourceName}** 交代了跟进事项：\n\n> ${input.note.replace(/\n+/g, '\n> ')}\n\n[在 Yulor 中查看报告](${targetUrl})`,
                            },
                        ).catch(() => false);
                    }
                }
            }
            return { inboxDelivered: true, dingtalkDelivered };
        },
        onTopicItemAdded: async (input) => {
            if (input.subscriberAccountIds.length === 0) return;
            notificationInboxStore.appendMany(
                input.subscriberAccountIds.map((accountId) => ({
                    accountId,
                    kind: 'resource_hub_topic' as const,
                    title: `订阅专题「${input.topicName}」新增条目`,
                    body: `${input.actorDisplayName} 加入了《${input.resourceName}》`,
                    statusBadge: '专题更新',
                    target: { type: 'resource_hub' as const, id: input.resourceId },
                })),
            );
            notifyInboxChanged(input.subscriberAccountIds);
        },
        onResourceComment: async (input) => {
            if (input.recipientAccountIds.length === 0) return;
            // Defense-in-depth: re-verify every recipient is currently enabled, approved, and still passes live resource read ACL.
            const liveRows = await db.account.findMany({
                where: { id: { in: input.recipientAccountIds }, enabled: true },
                select: { id: true, role: true },
            }).catch(() => null);
            if (!liveRows || liveRows.length === 0) return;
            const verifiedRecipients = liveRows
                .filter((row) => {
                    const role = (multiAccountEnabled() ? row.role : 'admin') as AccountRole;
                    if (role !== 'admin' && memberPolicyStore.isApprovalPending(row.id)) return false;
                    const viewer = {
                        accountId: row.id,
                        role,
                        isExecutive: role === 'admin' || role === 'executive' || memberPolicyStore.getExecutiveBriefing(row.id),
                        isResourceHubAdmin: role === 'admin' || memberPolicyStore.getResourceHubAdmin(row.id),
                    };
                    return nativeResourceHubStore.getResourceForViewer(input.resourceId, viewer) !== null;
                })
                .map((row) => row.id);
            if (verifiedRecipients.length === 0) return;
            const excerpt = input.body.length > 120 ? `${input.body.slice(0, 119)}…` : input.body;
            notificationInboxStore.appendMany(
                verifiedRecipients.map((accountId) => {
                    const mentioned = input.mentionAccountIds.includes(accountId);
                    return {
                        accountId,
                        kind: 'resource_hub_followup' as const,
                        title: mentioned
                            ? `${input.authorDisplayName} 在《${input.resourceName}》提到了你`
                            : `${input.authorDisplayName} 评论了《${input.resourceName}》`,
                        body: excerpt,
                        statusBadge: mentioned ? '提及' : '讨论',
                        target: { type: 'resource_hub' as const, id: input.resourceId },
                    };
                }),
            );
            notifyInboxChanged(verifiedRecipients);
            if (!input.notifyDingtalk) return;
            const dtRuntime = resolveDingtalkRuntime();
            const dtCreds = dtRuntime.botActive ? dtRuntime.credentials : null;
            if (!dtCreds) return;
            const bindings = await db.lmcDingtalkBinding.findMany({
                where: { accountId: { in: verifiedRecipients }, corpId: dtCreds.corpId, offboardedAt: null },
                select: { accountId: true, userId: true },
            }).catch(() => []);
            if (bindings.length === 0) return;
            const webUrl = `${origin.replace(/\/+$/, '')}/resources?id=${encodeURIComponent(input.resourceId)}`;
            const externalUrl = `dingtalk://dingtalkclient/page/link?url=${encodeURIComponent(webUrl)}&pc_slide=false`;
            for (const b of bindings) {
                if (!b.userId) continue;
                const mentioned = input.mentionAccountIds.includes(b.accountId);
                await sendProactiveDmMarkdown(
                    {
                        fetch: fetch as unknown as FetchLike,
                        getAppToken: () => dingtalkClientFor(dtCreds).getAppToken(),
                        onFailure: (detail) => logDingtalkDmFailure('resource-hub-comment', detail),
                    },
                    {
                        robotCode: dtCreds.appKey,
                        userId: b.userId,
                        title: mentioned ? `${input.authorDisplayName} 提到了你` : `资源中心新讨论`,
                        text: `**${input.authorDisplayName}** 在资源中心 **${input.resourceName}** ${mentioned ? '提到了你' : '发表了评论'}：\n\n> ${excerpt.replace(/\n+/g, '\n> ')}\n\n[在浏览器中查看（公司局域网内打开） →](${externalUrl})`,
                    },
                ).catch(() => false);
            }
        },
        onResourcePendingReview: async (input) => {
            if (input.reviewerAccountIds.length === 0) return;
            const prevChain = pendingResourceReviewNotifChains.get(input.resourceId) ?? Promise.resolve();
            const nextChain = prevChain.catch(() => {}).then(async () => {
                // Re-check live resource revision inside the per-resource serial queue so an out-of-order
                // earlier notification never closes a newer revision's card or delivers an obsolete card.
                const liveState = nativeResourceHubStore.getResourceRevisionState(input.resourceId);
                if (!liveState || liveState.reviewStatus !== 'pending') return;
                if (input.editRevision && liveState.editRevision !== input.editRevision) return;
                const effectiveRevision = input.editRevision || liveState.editRevision;
                const verPrefix = input.versionLabel ? `[${input.versionLabel}] ` : '';
                notificationInboxStore.appendMany(
                    input.reviewerAccountIds.map((accountId) => ({
                        accountId,
                        kind: 'resource_hub_review' as const,
                        title: `待确认公开：${input.resourceName}`,
                        body: `${verPrefix}AI 已提交到「${input.project} / ${input.type}」，暂仅本人可见，点击确认公开或保持私密`,
                        statusBadge: '待确认',
                        target: { type: 'resource_hub' as const, id: input.resourceId },
                    })),
                );
                notifyInboxChanged(input.reviewerAccountIds);
                const resourceUrl = `${origin.replace(/\/+$/, '')}/resources?review=pending&id=${encodeURIComponent(input.resourceId)}`;
                const descriptor = buildResourceHubReviewCardDescriptor({
                    resourceId: input.resourceId,
                    resourceName: input.resourceName,
                    project: input.project,
                    type: input.type,
                    authorName: input.authorName,
                    summary: input.summary,
                    versionLabel: input.versionLabel,
                    resourceUrl,
                    editRevision: effectiveRevision,
                });
                if (input.superseded) {
                    await dingtalkApprovalCards.markTargetPrefixResolved(
                        `resource_hub:${input.resourceId}`,
                        '资源已更新至新版本，旧确认卡片已失效，请确认最新卡片',
                        input.authorAccountId,
                        descriptor.targetKey,
                    ).catch(() => {});
                }
                descriptor.isPending = () => {
                    const live = nativeResourceHubStore.getResourceRevisionState(input.resourceId);
                    return !!live && !live.archived && live.reviewStatus === 'pending' && live.editRevision === effectiveRevision;
                };
                await sendReviewCards(input.reviewerAccountIds, descriptor, `[前往资源中心确认](${resourceUrl})`);
                // Post-delivery reconciliation (P2-4): if a concurrent Web decision resolved, hid, archived, or
                // superseded this revision while deliverCard was in flight, immediately close the freshly-registered card
                // with an accurate status matching the resource's real effective ACL and revision.
                const livePost = nativeResourceHubStore.getResourceRevisionState(input.resourceId);
                if (!livePost || livePost.archived || livePost.reviewStatus !== 'pending' || livePost.editRevision !== effectiveRevision) {
                    const postLine = !livePost
                        ? '该待确认资源已删除'
                        : livePost.archived
                            ? '该资源已归档，本版确认已结束'
                            : livePost.reviewStatus === 'rejected'
                                ? '该资源已设为仅本人可见'
                                : livePost.reviewStatus === 'approved' && livePost.effectiveRead === 'private'
                                    ? '该资源已改为仅本人可见，本版确认已结束'
                                    : livePost.reviewStatus === 'approved' && livePost.editRevision === effectiveRevision
                                        ? '该资源已完成确认并公开'
                                        : '资源已更新至新版本，本版确认已结束';
                    await dingtalkApprovalCards.markTargetResolved(
                        descriptor.targetKey,
                        postLine,
                        input.authorAccountId,
                    ).catch(() => {});
                }
            });
            pendingResourceReviewNotifChains.set(input.resourceId, nextChain);
            try {
                await nextChain;
            } finally {
                if (pendingResourceReviewNotifChains.get(input.resourceId) === nextChain) {
                    pendingResourceReviewNotifChains.delete(input.resourceId);
                }
            }
        },
        onResourceReviewed: async (input) => {
            const actedByOwner = input.reviewerAccountId === input.authorAccountId;
            const statusLine = input.decision === 'approve'
                ? (actedByOwner ? '已由发布者在网页端确认公开' : `已由 ${input.reviewerDisplayName} 在网页端审批通过并公开`)
                : input.decision === 'reject'
                    ? (actedByOwner ? '已由发布者在网页端设为仅本人可见' : `已由 ${input.reviewerDisplayName} 在网页端退回为仅本人可见`)
                    : '该待确认资源已改为私密或已删除';
            const prevChain = pendingResourceReviewNotifChains.get(input.resourceId) ?? Promise.resolve();
            const nextChain = prevChain.catch(() => {}).then(async () => {
                await dingtalkApprovalCards.markTargetPrefixResolved(
                    `resource_hub:${input.resourceId}`,
                    statusLine,
                    input.reviewerAccountId,
                ).catch(() => {});
            });
            pendingResourceReviewNotifChains.set(input.resourceId, nextChain);
            try {
                await nextChain;
            } finally {
                if (pendingResourceReviewNotifChains.get(input.resourceId) === nextChain) {
                    pendingResourceReviewNotifChains.delete(input.resourceId);
                }
            }
            if (!actedByOwner && (input.decision === 'approve' || input.decision === 'reject')) {
                await notifyResourceReviewAuthor({
                    resourceId: input.resourceId,
                    resourceName: input.resourceName,
                    authorAccountId: input.authorAccountId,
                    decision: input.decision,
                    reviewerAccountId: input.reviewerAccountId,
                    reviewerDisplayName: input.reviewerDisplayName,
                    note: input.note,
                }).catch(() => {});
            }
        },
        verifySessionOwner: async (accountId: string, sessionId: string) => {
            const row = await db.session.findFirst({
                where: { id: sessionId, accountId },
                select: { id: true },
            });
            return Boolean(row);
        },
        onAutoSyncConflict: async ({ accountId, sessionId, resourceName }) => {
            notificationInboxStore.appendMany([{
                accountId,
                kind: 'resource_hub_conflict',
                title: `资源中心自动更新已暂停：${resourceName}`,
                body: '线上版本已被他人更新，为避免覆盖改动，本次定稿未自动替换，请返回会话核对后手动确认。',
                statusBadge: '版本冲突',
                target: { type: 'session', id: sessionId },
            }]);
            notifyInboxChanged([accountId]);
        },
    });
    registerDingtalkForwardRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        multiAccountEnabled,
        fetch: fetch as unknown as DingtalkMediaFetchLike,
        companyChannel: () => {
            const runtime = resolveDingtalkRuntime();
            if (!runtime.botActive || !runtime.credentials) return null;
            const credentials = runtime.credentials;
            return {
                robotCode: credentials.appKey,
                corpId: credentials.corpId,
                getAppToken: () => dingtalkClientFor(credentials).getAppToken(),
                allowGroup: runtime.botAllowGroup,
                allowedGroups: runtime.botAllowedGroups.map((cid) => ({
                    conversationId: cid,
                    label: runtime.botAllowedGroupNames[cid] || `钉钉群 ${cid.slice(0, 12)}`,
                })),
            };
        },
        personalChannel: async (accountId: string) => {
            const access = await personalBotAccess(accountId).catch(() => null);
            if (!access?.enabled || access.approvalPending || !access.personalBot) return null;
            const runtime = personalBotStore.runtime(accountId, true);
            if (!runtime.botActive || !runtime.credentials) return null;
            const credentials = runtime.credentials;
            return {
                robotCode: credentials.appKey,
                corpId: credentials.corpId,
                getAppToken: () => personalBotAppTokenFor(credentials),
                allowGroup: runtime.botAllowGroup,
                allowedGroups: runtime.botAllowedGroups.map((cid) => ({
                    conversationId: cid,
                    label: runtime.botAllowedGroupNames[cid] || `个人机器人群 ${cid.slice(0, 12)}`,
                })),
            };
        },
        loadActor: async (accountId: string, corpId: string | null) => {
            const acct = await db.account.findUnique({
                where: { id: accountId },
                select: { id: true, role: true, enabled: true, username: true, firstName: true, lastName: true },
            });
            if (!acct) return null;
            const role = (multiAccountEnabled() ? acct.role : 'admin') as AccountRole;
            const approvalPending = role !== 'admin' && memberPolicyStore.isApprovalPending(acct.id);
            const botAccess = resolveDingtalkBotAccess(role, memberPolicyStore.getDingtalkBotAccess(acct.id));
            const [binding, depts] = await Promise.all([
                db.lmcDingtalkBinding.findUnique({
                    where: { accountId: acct.id },
                    select: { corpId: true, userId: true, offboardedAt: true },
                }),
                resolveAccountDepartments([acct.id]).catch(() => null),
            ]);
            const validBinding = Boolean(
                binding
                && !binding.offboardedAt
                && binding.userId
                && (!corpId || binding.corpId === corpId),
            );
            const fullName = [acct.firstName, acct.lastName]
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .join(' ')
                .trim();
            return {
                id: acct.id,
                role,
                enabled: acct.enabled,
                approvalPending,
                displayName: fullName || acct.username?.trim() || acct.id.slice(0, 8),
                department: depts?.get(acct.id)?.topDeptName ?? null,
                companyBotAllowed: botAccess.companyBot,
                personalBotAllowed: botAccess.personalBot,
                dingtalkUserId: validBinding ? binding!.userId : null,
                dingtalkCorpId: validBinding ? binding!.corpId : null,
            };
        },
        listColleagues: async (corpId: string) => {
            const bindings = await db.lmcDingtalkBinding.findMany({
                where: { corpId, offboardedAt: null },
                include: {
                    account: {
                        select: { id: true, role: true, enabled: true, username: true, firstName: true, lastName: true, avatar: true },
                    },
                },
                take: 1000,
            });
            const activeRows = bindings.filter((row) =>
                row.account.enabled
                && (row.account.role === 'admin' || !memberPolicyStore.isApprovalPending(row.account.id)),
            );
            const depts = await resolveAccountDepartments(activeRows.map((row) => row.account.id)).catch(() => null);
            return activeRows.map((row) => {
                const acct = row.account;
                const fullName = [acct.firstName, acct.lastName]
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .join(' ')
                    .trim();
                const avatarObj = acct.avatar && typeof acct.avatar === 'object'
                    ? (acct.avatar as { path?: unknown; url?: unknown })
                    : null;
                const avatarUrl = typeof avatarObj?.path === 'string' && avatarObj.path.trim()
                    ? getPublicUrl(avatarObj.path.trim())
                    : (typeof avatarObj?.url === 'string' && avatarObj.url.trim() ? avatarObj.url.trim() : null);
                return {
                    accountId: acct.id,
                    username: acct.username?.trim() || null,
                    displayName: fullName || acct.username?.trim() || acct.id.slice(0, 8),
                    department: depts?.get(acct.id)?.topDeptName ?? null,
                    avatarUrl,
                    dingtalkUserId: row.userId,
                };
            });
        },
        canReadSession: async (accountId: string, sessionId: string) => Boolean(await readableSession(accountId, sessionId, 'web')),
        canReadFile: async (accountId: string, assetId: string) => Boolean(await readableFile(accountId, assetId, 'web')),
        audit: async (entry) => {
            await db.lmcAccessAudit.create({
                data: {
                    actorId: entry.actorId,
                    targetId: entry.targetId,
                    kind: 'session',
                    action: entry.action,
                    ...(entry.after ? { after: entry.after as Prisma.InputJsonValue } : {}),
                },
            });
        },
        log: (message: string) => console.warn(message),
    });
    // Both opt-in features consume sealed session summaries only. Never read the transcript.
    const workFields = { id: true, tag: true, seq: true, metadata: true, dataEncryptionKey: true } as const;
    const readWork = async (accountId: string, row: { id: string; tag: string; seq: number; metadata: string; dataEncryptionKey: Uint8Array | null }) => {
        if (!row.dataEncryptionKey || excludedWorkTag(row.tag)) return null;
        const meta = await db.$transaction(tx => lmcAuth.withResourceKey(tx,
            { accountId, ownerKey: row.dataEncryptionKey!, keyMode: 'sealed' }, key => decryptResourceJson(key, row.metadata)));
        const text = workSummary(row.tag, meta);
        return text === null ? null : { sessionId: row.id, seq: row.seq, text };
    };
    const liaisonRoutesHandle = registerLiaisonAndExecutiveRoutes(app, {
        hasOnlineSession: async accountId => !!await db.session.findFirst({ where: { accountId, active: true }, select: { id: true } }),
        readOfflineWork: async (accountId, _pinned, publishedIds) => {
            const rows = await db.session.findMany({ where: { accountId, id: { in: publishedIds }, active: false },
                select: workFields, orderBy: { updatedAt: 'desc' }, take: 24 });
            // Metadata attests eligibility only. No unpublished text crosses into the reply path.
            const results = await Promise.all(rows.map(row => readWork(accountId, row).catch(() => null)));
            return results.flatMap(r => r ? [{ sessionId: r.sessionId }] : []);
        },
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        multiAccountEnabled,
        loadActor: async (accountId: string) => {
            const acct = await db.account.findUnique({
                where: { id: accountId },
                select: { id: true, role: true, enabled: true, username: true, firstName: true, lastName: true },
            });
            if (!acct) return null;
            const role = (multiAccountEnabled() ? acct.role : 'admin') as AccountRole;
            const approvalPending = role !== 'admin' && memberPolicyStore.isApprovalPending(acct.id);
            const depts = await resolveAccountDepartments([acct.id]).catch(() => null);
            const fullName = [acct.firstName, acct.lastName]
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .join(' ')
                .trim();
            const adminNote = memberPolicyStore.getAdminNote(acct.id)?.trim() || '';
            return {
                id: acct.id,
                role,
                enabled: acct.enabled,
                approvalPending,
                displayName: adminNote || fullName || acct.username?.trim() || acct.id.slice(0, 8),
                department: depts?.get(acct.id)?.topDeptName ?? null,
                teamLiaisonEnabled: resolveTeamLiaisonEnabled(role, memberPolicyStore.getTeamLiaisonPolicy(acct.id)),
                executiveBriefing: role === 'admin' || role === 'executive' || memberPolicyStore.getExecutiveBriefing(acct.id),
            };
        },
        listMembers: async () => {
            const rows = await db.account.findMany({
                where: withHumanAccountWhere({ enabled: true }),
                select: { id: true, role: true, enabled: true, username: true, firstName: true, lastName: true, avatar: true },
                take: 1000,
            });
            const activeAccounts = rows.filter((acct) =>
                acct.role === 'admin' || !memberPolicyStore.isApprovalPending(acct.id),
            );
            const ids = activeAccounts.map((a) => a.id);
            const [depts, activeSessions] = await Promise.all([
                resolveAccountDepartments(ids).catch(() => null),
                ids.length > 0
                    ? db.session.findMany({
                        where: { accountId: { in: ids }, active: true },
                        select: { accountId: true },
                        distinct: ['accountId'],
                    })
                    : Promise.resolve([]),
            ]);
            const activeAccountSet = new Set(activeSessions.map((s) => s.accountId));
            return activeAccounts.map((acct) => {
                const role = (multiAccountEnabled() ? acct.role : 'admin') as AccountRole;
                const fullName = [acct.firstName, acct.lastName]
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .join(' ')
                    .trim();
                const avatarObj = acct.avatar && typeof acct.avatar === 'object'
                    ? (acct.avatar as { path?: unknown; url?: unknown })
                    : null;
                const avatarUrl = typeof avatarObj?.path === 'string' && avatarObj.path.trim()
                    ? getPublicUrl(avatarObj.path.trim())
                    : (typeof avatarObj?.url === 'string' && avatarObj.url.trim() ? avatarObj.url.trim() : null);
                const adminNote = memberPolicyStore.getAdminNote(acct.id)?.trim() || '';
                return {
                    accountId: acct.id,
                    username: acct.username?.trim() || null,
                    displayName: adminNote || fullName || acct.username?.trim() || acct.id.slice(0, 8),
                    department: depts?.get(acct.id)?.topDeptName ?? null,
                    avatarUrl,
                    role,
                    teamLiaisonEnabled: resolveTeamLiaisonEnabled(role, memberPolicyStore.getTeamLiaisonPolicy(acct.id)),
                    hasActiveSession: activeAccountSet.has(acct.id),
                };
            });
        },
        ownsSession: async (accountId: string, sessionId: string) => {
            const row = await db.session.findFirst({ where: { id: sessionId, accountId }, select: { id: true, tag: true } });
            return Boolean(row && !isConfidentialSessionTag(row.tag));
        },
        isSessionLive: async (accountId: string, sessionId: string) => {
            const row = await db.session.findFirst({
                where: { id: sessionId, accountId, active: true },
                select: { id: true, tag: true },
            });
            return Boolean(row && !isConfidentialSessionTag(row.tag));
        },
        listLiveSessionIds: async (accountIds?: string[]) => {
            const rows = await db.session.findMany({
                where: {
                    active: true,
                    ...(accountIds && accountIds.length > 0 ? { accountId: { in: accountIds } } : {}),
                },
                select: { id: true, tag: true },
                take: 2000,
            });
            return new Set(rows.filter((r) => !isConfidentialSessionTag(r.tag)).map((r) => r.id));
        },
        listTeamKnowledge: async (viewer) => {
            const audienceCtx = viewer.role === 'admin'
                ? null
                : await loadAccountAudienceContext(viewer.accountId).catch(() => null);
            const raw = marketplaceStore.listPublishedTeamKnowledge({
                accountId: viewer.accountId,
                role: viewer.role,
                audienceCtx,
            });
            const authorIds = [...new Set(raw.map((r) => r.authorAccountId).filter((id): id is string => Boolean(id)))];
            const authors = authorIds.length > 0
                ? await db.account.findMany({
                    where: { id: { in: authorIds } },
                    select: { id: true, username: true, firstName: true, lastName: true },
                })
                : [];
            const nameById = new Map(authors.map((a) => {
                const full = [a.firstName, a.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
                return [a.id, full || a.username?.trim() || a.id.slice(0, 8)];
            }));
            const marketplaceHits = raw.map((item) => ({
                id: item.id,
                kind: item.kind,
                name: item.name,
                description: item.description,
                authorName: item.authorAccountId ? (nameById.get(item.authorAccountId) ?? null) : null,
                usageCount: item.usageCount,
                scope: item.scope,
            }));
            const crystalHits = await defaultSharedKnowledgeClient.listExecutiveHits().catch(() => []);
            return [...crystalHits, ...marketplaceHits];
        },
        listTeamRoutineRecaps: async (viewer) => {
            const kvRows = await db.userKVStore.findMany({
                where: { key: 'lmc:routines:v1', value: { not: null } },
                select: { accountId: true, value: true },
                take: 200,
            });
            const acctIds = [...new Set(kvRows.map((r) => r.accountId))];
            if (acctIds.length === 0) return [];
            const [accts, depts] = await Promise.all([
                db.account.findMany({
                    where: { id: { in: acctIds }, enabled: true },
                    select: { id: true, role: true, username: true, firstName: true, lastName: true },
                }),
                resolveAccountDepartments(acctIds).catch(() => null),
            ]);
            const acctMap = new Map(accts.map((a) => {
                const full = [a.firstName, a.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
                return [a.id, {
                    name: full || a.username?.trim() || a.id.slice(0, 8),
                    role: (multiAccountEnabled() ? a.role : 'admin') as AccountRole,
                }];
            }));
            const out: Array<{
                id: string;
                title: string;
                ownerAccountId: string;
                ownerName: string;
                department: string | null;
                scheduleKind: string;
                enabled: boolean;
                lastStatus: 'ok' | 'error' | null;
                lastSummary: string | null;
                lastRunAt: number | null;
            }> = [];
            for (const row of kvRows) {
                const owner = acctMap.get(row.accountId);
                if (!owner) continue;
                // Hide admin personal routines from non-admin executives (matches kvRoutes.ts:129).
                if (viewer.role !== 'admin' && owner.role === 'admin') continue;
                // Honor member & admin liaison opt-out / work-digest sharing preferences.
                const liaisonPolicyAllowed = resolveTeamLiaisonEnabled(owner.role, memberPolicyStore.getTeamLiaisonPolicy(row.accountId));
                const ownerPrefs = teamLiaisonStore.getPrefs(row.accountId);
                if (!liaisonPolicyAllowed || !ownerPrefs.enabled || !ownerPrefs.shareWorkDigest) continue;
                const routines = parseStoredRoutinesBuffer(row.value);
                for (const r of routines) {
                    if (!r.enabled && !r.lastRunAt) continue;
                    out.push({
                        id: r.id,
                        title: r.title,
                        ownerAccountId: row.accountId,
                        ownerName: owner.name,
                        department: depts?.get(row.accountId)?.topDeptName ?? null,
                        scheduleKind: r.scheduleKind,
                        enabled: r.enabled,
                        lastStatus: r.lastStatus ?? null,
                        lastSummary: r.lastSummary ?? null,
                        lastRunAt: r.lastRunAt ?? null,
                    });
                }
            }
            return out;
        },
        listSharedSessionsForActor: async (accountId: string, authKind) => {
            const loaded = await loadSharedSessionGrants(accountId, authKind);
            if (loaded.sharedIds.length === 0) return [];
            const rows = await db.session.findMany({
                where: { id: { in: loaded.sharedIds } },
                select: { id: true, accountId: true, active: true, updatedAt: true },
                orderBy: { updatedAt: 'desc' },
                take: 100,
            });
            const ownerIds = [...new Set(rows.map((r) => r.accountId))];
            const [owners, depts] = await Promise.all([
                db.account.findMany({
                    where: { id: { in: ownerIds } },
                    select: { id: true, username: true, firstName: true, lastName: true },
                }),
                resolveAccountDepartments(ownerIds).catch(() => null),
            ]);
            const ownerNames = new Map(owners.map((a) => {
                const full = [a.firstName, a.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
                return [a.id, full || a.username?.trim() || a.id.slice(0, 8)];
            }));
            return rows.map((row) => ({
                sessionId: row.id,
                ownerAccountId: row.accountId,
                ownerName: ownerNames.get(row.accountId) ?? row.accountId.slice(0, 8),
                department: depts?.get(row.accountId)?.topDeptName ?? null,
                active: row.active === true,
                updatedAt: row.updatedAt.getTime(),
            }));
        },
        listSpecialistsIntel: async (viewer) => {
            const audienceCtx = viewer.role === 'admin'
                ? null
                : await loadAccountAudienceContext(viewer.accountId).catch(() => null);
            return specialistStore.listLiveReadingRoomSpecialists(Date.now(), {
                accountId: viewer.accountId,
                role: viewer.role,
                audienceCtx,
            }).map((s) => ({
            id: s.id,
            name: s.name,
            role: s.role,
            duty: s.duty,
            icon: s.icon,
            status: s.status,
            runs7d: s.runs7d,
            completed7d: s.completed7d,
            pendingApprovals: s.pendingApprovals,
            lastRunAt: s.lastRunAt,
            lastSummary: s.lastSummary,
            latestDeliverable: s.latestDeliverable
                ? { label: s.latestDeliverable.label, url: s.latestDeliverable.url, kind: s.latestDeliverable.kind }
                : null,
            }));
        },
        listExecutiveResources: async (viewer) => {
            if (!isNativeResourceHubEnabled()) return [];
            const lib = nativeResourceHubStore.getLibraryForViewer(viewer, { includeArchived: false });
            return lib.resources.map((r) => ({
                id: r.id,
                name: r.name,
                project: r.project,
                type: r.type,
                description: r.description,
                conclusion: r.conclusion ?? null,
                ownerName: r.ownerName,
                hosted: r.hosted,
                url: r.url,
                submittedToExecutive: r.submittedToExecutive,
                pinnedGlobally: r.pinnedGlobally,
                updatedAt: r.updatedAt,
            }));
        },
        listExecutiveMemberSessions: async ({ viewerRole, viewerAccountId, identityFilter, query, department, member, limit }) => {
            const isAdmin = viewerRole === 'admin';
            const accounts = await db.account.findMany({
                where: isAdmin ? {} : { enabled: true },
                select: { id: true, username: true, firstName: true, lastName: true, role: true },
                take: isAdmin ? 2000 : 1000,
            });
            const accountIds = accounts.map((a) => a.id);
            const [depts, policyMap] = await Promise.all([
                resolveAccountDepartments(accountIds).catch(() => null),
                Promise.resolve(memberPolicyStore.list(accountIds)),
            ]);
            const lookup = indexIdentities(accounts, Object.fromEntries(accountIds.map(id => [id, policyMap[id]?.adminNote ?? ''])));
            const audience = isAdmin ? null : await loadAccountAudienceContext(viewerAccountId).catch(() => null);
            const identities = new Map(accounts.map(a => [a.id, lookup(a)]));
            const deptLower = department?.trim().toLowerCase() ?? '';
            const memberLower = member?.trim().toLowerCase() ?? '';
            const eligibleAccountMap = new Map<string, { id: string; username: string | null; displayName: string; role: AccountRole; department: string | null }>();
            for (const a of accounts) {
                const role = (a.role as AccountRole) ?? 'member';
                const identity = identities.get(a.id)!;
                if (identityFilter && identityFilter !== 'all' && identity.fields.identityKind !== identityFilter) continue;
                if (!mayInspectIdentity(identity, viewerAccountId, viewerRole, audience)) continue;
                if (!isAdmin && role === 'admin') continue;
                const full = [a.firstName, a.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
                const note = policyMap[a.id]?.adminNote?.trim() || '';
                const displayName = identity.spec?.name || note || full || a.username?.trim() || a.id.slice(0, 8);
                const dept = depts?.get(identity.owner?.id ?? a.id)?.topDeptName ?? null;
                if (deptLower && !(dept ?? '').toLowerCase().includes(deptLower)) continue;
                if (memberLower) {
                    const memberHay = [displayName, full, a.username, note, a.id, identity.fields.badgeNumber, identity.fields.ownerDisplayName].filter(Boolean).join(' ').toLowerCase();
                    if (!memberHay.includes(memberLower)) continue;
                }
                eligibleAccountMap.set(a.id, { id: a.id, username: a.username, displayName, role, department: dept });
            }
            if (eligibleAccountMap.size === 0) return [];
            const eligibleIds = Array.from(eligibleAccountMap.keys());
            const qWords = (query ?? '').trim().toLowerCase().split(/\s+/).filter(Boolean);
            const results: import('./liaison/routes').ExecutiveMemberSessionHit[] = [];
            const batchSize = isAdmin ? 250 : (memberLower || deptLower ? 120 : 220);
            const maxBatches = isAdmin ? (qWords.length > 0 || memberLower || deptLower ? 12 : 4) : 2;
            let cursorUpdatedAt: Date | null = null;
            let cursorId: string | null = null;
            for (let batchIdx = 0; batchIdx < maxBatches && results.length < limit; batchIdx++) {
                const cursorFilter: Record<string, unknown> = cursorUpdatedAt && cursorId
                    ? {
                        OR: [
                            { updatedAt: { lt: cursorUpdatedAt } },
                            { updatedAt: cursorUpdatedAt, id: { lt: cursorId } },
                        ],
                    }
                    : {};
                const rows: Array<{
                    id: string;
                    accountId: string;
                    tag: string;
                    seq: number;
                    active: boolean;
                    metadata: string;
                    dataEncryptionKey: Uint8Array | null;
                    updatedAt: Date;
                }> = await db.session.findMany({
                    where: {
                        accountId: { in: eligibleIds },
                        seq: { gt: 0 },
                        dataEncryptionKey: { not: null },
                        ...cursorFilter,
                    },
                    orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
                    take: batchSize,
                    select: {
                        id: true,
                        accountId: true,
                        tag: true,
                        seq: true,
                        active: true,
                        metadata: true,
                        dataEncryptionKey: true,
                        updatedAt: true,
                    },
                });
                if (rows.length === 0) break;
                const protectedRows = rows.filter(row => row.tag.startsWith('specialist:')
                    || identities.get(row.accountId)?.fields.identityKind === 'specialist');
                const allowed = await inspectableSpecialistSessions(protectedRows, viewerAccountId, viewerRole);
                const lastRow = rows[rows.length - 1];
                cursorUpdatedAt = lastRow.updatedAt;
                cursorId = lastRow.id;
                for (const row of rows) {
                    if (!isAdmin && (row.tag.startsWith('specialist:') || identities.get(row.accountId)?.fields.identityKind === 'specialist')
                        && !allowed.has(row.id)) continue;
                    if (!isAdmin && isConfidentialSessionTag(row.tag)) continue;
                    if (!isAdmin && typeof row.tag === 'string' && row.tag.startsWith('group:')) continue;
                    if (!row.dataEncryptionKey) continue;
                    const owner = eligibleAccountMap.get(row.accountId);
                    if (!owner) continue;
                    let meta: Record<string, unknown> | null = null;
                    try {
                        const decrypted = await db.$transaction((tx) => lmcAuth.withResourceKey(
                            tx,
                            { accountId: row.accountId, ownerKey: row.dataEncryptionKey!, keyMode: 'sealed' },
                            (key) => decryptResourceJson(key, row.metadata),
                        ));
                        if (decrypted && typeof decrypted === 'object' && !Array.isArray(decrypted)) {
                            meta = decrypted as Record<string, unknown>;
                        }
                    } catch {
                        if (!isAdmin) continue;
                    }
                    if (!isAdmin && (!meta || isConfidentialSession({ tag: row.tag, metadata: meta }))) continue;
                    // Skip automated hub child workers for non-admin executives unless explicitly searched; full admin sees all.
                    const orchRole = (meta?.orchestration as { role?: unknown } | null | undefined)?.role;
                    if (!isAdmin && orchRole === 'worker' && qWords.length === 0) continue;
                    const summaryObj = meta?.summary as { text?: unknown } | null | undefined;
                    const rawSummary = typeof summaryObj?.text === 'string' && summaryObj.text.trim() ? summaryObj.text.trim() : null;
                    const rawName = typeof meta?.name === 'string' && meta.name.trim() ? meta.name.trim() : '';
                    const rawPath = typeof meta?.path === 'string' ? meta.path.trim() : '';
                    const rawProject = rawPath
                        ? (isAdmin ? rawPath : (rawPath.split(/[\\/]/).filter(Boolean).pop() ?? rawPath))
                        : null;
                    const rawEngine = typeof meta?.flavor === 'string' && meta.flavor.trim() ? meta.flavor.trim() : 'agent';
                    // Scrub FULL summary FIRST before deriving fallback title so a JSON secret straddling char 60 can never leak or match `q=`.
                    const safeOwnerName = isAdmin ? owner.displayName : scrubLiaisonText(owner.displayName, 60, false);
                    const safeSummary = rawSummary ? (isAdmin ? rawSummary.slice(0, 600) : scrubLiaisonText(rawSummary, 320, false)) : null;
                    const scrubbedName = rawName && rawName !== '新对话'
                        ? (isAdmin ? rawName.slice(0, 200) : scrubLiaisonText(rawName, 120, false))
                        : '';
                    const safeTitle = scrubbedName || (safeSummary ? Array.from(safeSummary).slice(0, 60).join('') : '') || '工作会话';
                    const safeProject = rawProject ? (isAdmin ? rawProject.slice(0, 200) : scrubLiaisonText(rawProject, 120, false)) : null;
                    const safeEngine = (isAdmin ? rawEngine.slice(0, 48) : scrubLiaisonText(rawEngine, 32, false)) || 'agent';
                    if (qWords.length > 0) {
                        const hay = [safeOwnerName, owner.username, owner.department, safeTitle, safeSummary, safeProject, safeEngine]
                            .filter(Boolean)
                            .join(' ')
                            .toLowerCase();
                        if (!qWords.every((w) => hay.includes(w))) continue;
                    }
                    results.push({
                        sessionId: row.id,
                        accountId: row.accountId,
                        ...identities.get(row.accountId)!.fields,
                        canApproveTools: isAdmin && specialistToolApprover(row, viewerAccountId, viewerRole),
                        ownerName: safeOwnerName,
                        ownerRole: owner.role,
                        department: owner.department,
                        title: safeTitle,
                        summary: safeSummary,
                        project: safeProject,
                        engine: safeEngine,
                        active: row.active === true,
                        seq: row.seq,
                        updatedAt: row.updatedAt.getTime(),
                    });
                    if (results.length >= limit) break;
                }
                if (rows.length < batchSize) break;
            }
            return results;
        },
        readExecutiveMemberSessionTranscript: async ({ viewerRole, viewerAccountId, sessionId, limit, beforeSeq }) => {
            const isAdmin = viewerRole === 'admin';
            const target = await db.session.findUnique({
                where: { id: sessionId },
                select: {
                    id: true,
                    accountId: true,
                    tag: true,
                    seq: true,
                    active: true,
                    metadata: true,
                    dataEncryptionKey: true,
                    updatedAt: true,
                },
            });
            if (!target) return null;
            const owner = await db.account.findUnique({
                where: { id: target.accountId },
                select: { id: true, username: true, firstName: true, lastName: true, role: true },
            });
            if (!owner) return null;
            const specs = isSpecialistServiceUsername(owner.username) ? specialistStore.listSpecialists() : [];
            const specOwnerId = specs.find(s => s.serviceAccountId === owner.id)?.ownerAccountId;
            const principal = specOwnerId ? await db.account.findUnique({ where: { id: specOwnerId },
                select: { id: true, username: true, firstName: true, lastName: true, role: true } }) : null;
            const identity = indexIdentities(principal ? [owner, principal] : [owner],
                principal ? memberPolicyStore.listAdminNotes([principal.id]) : {}, specs)(owner);
            const ownerRole = (owner.role as AccountRole) ?? 'member';
            if (!isAdmin && ownerRole === 'admin') {
                throw new AccessError(403, 'admin_session_protected', '管理员个人会话受保护，不在高管跨成员查阅范围内');
            }
            if (!mayInspectIdentity(identity, viewerAccountId, viewerRole,
                isAdmin ? null : await loadAccountAudienceContext(viewerAccountId).catch(() => null))) {
                throw new AccessError(403, 'session_forbidden', '无权查看该会话');
            }
            if (!isAdmin && (identity.fields.identityKind === 'specialist' || target.tag.startsWith('specialist:'))
                && !(await inspectableSpecialistSessions([target], viewerAccountId, viewerRole)).has(target.id)) {
                throw new AccessError(403, 'session_forbidden', '无权查看该会话');
            }
            // Non-admin executives strictly cannot read confidential sessions; full admin is unrestricted for holistic troubleshooting.
            if (!isAdmin && isConfidentialSessionTag(target.tag)) {
                throw new AccessError(403, 'confidential_transcript_isolated', '机密专属会话仅限本会话访问，不可经跨成员接口查阅');
            }
            if (!target.dataEncryptionKey) {
                throw new AccessError(409, 'transcript_unsealed', '目标会话未托管跨机密钥，暂无法读取');
            }
            const [depts, policyMap] = await Promise.all([
                resolveAccountDepartments([owner.id]).catch(() => null),
                Promise.resolve(memberPolicyStore.list([owner.id])),
            ]);
            const { meta, entries, hasMore: dbHasMore, minPageSeq } = await db.$transaction(async (tx) => {
                const rows = await tx.sessionMessage.findMany({
                    where: { sessionId: target.id, seq: { lt: beforeSeq ?? 2_147_483_647 } },
                    orderBy: { seq: 'desc' },
                    take: limit + 1,
                    select: { seq: true, content: true, createdAt: true },
                });
                const more = rows.length > limit;
                const page = more ? rows.slice(0, limit) : rows;
                const lowestSeqInPage = page.length > 0 ? page[page.length - 1].seq : null;
                return lmcAuth.withResourceKey(
                    tx,
                    { accountId: target.accountId, ownerKey: target.dataEncryptionKey!, keyMode: 'sealed' },
                    (key) => {
                        let parsedMeta: Record<string, unknown> | null = null;
                        try {
                            const dec = decryptResourceJson(key, target.metadata);
                            if (dec && typeof dec === 'object' && !Array.isArray(dec)) {
                                parsedMeta = dec as Record<string, unknown>;
                            }
                        } catch {
                            parsedMeta = null;
                        }
                        // Non-admin fails closed when metadata cannot be verified or indicates a confidential session.
                        if (!isAdmin && (!parsedMeta || isConfidentialSession({ tag: target.tag, metadata: parsedMeta }))) {
                            throw new AccessError(403, 'confidential_transcript_isolated', '机密专属会话或元数据不可验证的会话不可经此接口查阅');
                        }
                        const out: Array<{ seq: number; createdAt: number | null; body: unknown }> = [];
                        for (const row of page) {
                            const content = row.content as { t?: unknown; c?: unknown } | null;
                            if (!content || content.t !== 'encrypted' || typeof content.c !== 'string') continue;
                            try {
                                out.push({
                                    seq: row.seq,
                                    createdAt: row.createdAt ? row.createdAt.getTime() : null,
                                    body: decryptResourceJson(key, content.c),
                                });
                            } catch {
                                // Skip frames that fail integrity check.
                            }
                        }
                        return { meta: parsedMeta, entries: out, hasMore: more, minPageSeq: lowestSeqInPage };
                    },
                );
            });
            const full = [owner.firstName, owner.lastName].filter((s): s is string => typeof s === 'string' && s.trim().length > 0).join(' ').trim();
            const note = policyMap[owner.id]?.adminNote?.trim() || '';
            const ownerName = identity.spec?.name || note || full || owner.username?.trim() || owner.id.slice(0, 8);
            const summaryObj = meta?.summary as { text?: unknown } | null | undefined;
            const rawSummary = typeof summaryObj?.text === 'string' && summaryObj.text.trim() ? summaryObj.text.trim() : null;
            const safeSummary = rawSummary ? (isAdmin ? rawSummary.slice(0, 600) : scrubLiaisonText(rawSummary, 320, false)) : null;
            const rawName = typeof meta?.name === 'string' && meta.name.trim() ? meta.name.trim() : '';
            const scrubbedName = rawName && rawName !== '新对话'
                ? (isAdmin ? rawName.slice(0, 200) : scrubLiaisonText(rawName, 120, false))
                : '';
            const title = scrubbedName || (safeSummary ? Array.from(safeSummary).slice(0, 60).join('') : '') || '工作会话';
            const rawPath = typeof meta?.path === 'string' ? meta.path.trim() : '';
            const project = rawPath
                ? (isAdmin ? rawPath.slice(0, 200) : scrubLiaisonText(rawPath.split(/[\\/]/).filter(Boolean).pop() ?? rawPath, 120, false))
                : null;
            const rawEngine = typeof meta?.flavor === 'string' && meta.flavor.trim() ? meta.flavor.trim() : 'agent';
            const engine = (isAdmin ? rawEngine.slice(0, 48) : scrubLiaisonText(rawEngine, 32, false)) || 'agent';
            const compacted = compactExecutiveTranscriptTurns(entries, isAdmin ? { preserveRaw: true } : undefined);
            return {
                session: {
                    sessionId: target.id,
                    ...identity.fields,
                    canApproveTools: isAdmin && specialistToolApprover(target, viewerAccountId, viewerRole),
                    accountId: target.accountId,
                    ownerName,
                    ownerRole,
                    department: depts?.get(owner.id)?.topDeptName ?? null,
                    title,
                    summary: safeSummary,
                    project,
                    engine,
                    active: target.active === true,
                    seq: target.seq,
                    updatedAt: target.updatedAt.getTime(),
                },
                turns: compacted.turns,
                hasMore: dbHasMore || compacted.trimmedByBudget,
                oldestSeq: compacted.oldestSeq ?? minPageSeq,
            };
        },
        onApprovalRequired: async (rec) => {
            await notifyLiaisonApprovalRequired(createUnifiedNotifierDeps(), {
                requestId: rec.id,
                toAccountId: rec.toAccountId,
                fromAccountId: rec.fromAccountId,
                fromName: rec.fromDisplayName,
                fromDepartment: rec.fromDepartment,
                kind: rec.kind,
                subject: rec.subject,
                question: rec.question,
                escalatedReason: rec.escalatedReason,
            });
        },
        onAutoAnswered: async (rec) => {
            await notifyLiaisonAutoAnswered(createUnifiedNotifierDeps(), {
                requestId: rec.id,
                ownerAccountId: rec.toAccountId,
                fromAccountId: rec.fromAccountId,
                fromName: rec.fromDisplayName,
                subject: rec.subject,
                answerPreview: rec.answer ?? '',
            });
        },
        onReplyReceived: async (rec) => {
            void dingtalkApprovalCards.markTargetResolved(
                `liaison:${rec.id}`,
                rec.status === 'declined' ? '已在网页端婉拒' : rec.status === 'expired' ? '协同请求已过期' : '已在网页端完成回复',
                rec.toAccountId,
            ).catch(() => {});
            await notifyLiaisonReplyReceived(createUnifiedNotifierDeps(), {
                requestId: rec.id,
                requesterAccountId: rec.fromAccountId,
                responderAccountId: rec.toAccountId,
                responderName: rec.toDisplayName,
                subject: rec.subject,
                outcome: rec.status === 'declined' ? 'declined' : rec.status === 'expired' ? 'expired' : 'answered',
                preview: rec.answer ?? '',
            });
        },
        notifyRealtime: (accountIds: string[]) => notifyLiaisonChanged(accountIds),
        audit: async (entry) => {
            if (entry.action === 'liaison.decision.approve_ai' && typeof entry.after?.id === 'string') {
                void dingtalkApprovalCards.markTargetResolved(
                    `liaison:${entry.after.id}`,
                    '已在网页端批准由 AI 应答',
                    entry.actorId,
                ).catch(() => {});
            }
            await db.lmcAccessAudit.create({
                data: {
                    actorId: entry.actorId,
                    targetId: entry.targetId,
                    kind: 'session',
                    action: entry.action,
                    ...(entry.after ? { after: entry.after as Prisma.InputJsonValue } : {}),
                },
            });
        },
        log: (message: string) => console.warn(message),
    });
    liaisonDecisionBridge = liaisonRoutesHandle.applyOwnerDecision;
    const receiptQueue = createDingtalkQueue<{ runId: string; status: string; approvalId?: string }>('specialist-receipts', {
        log: message => console.warn(message),
    });
    const deliverReceipt = (run: import('./specialists/types').SpecialistRun, specialist: import('./specialists/types').DigitalSpecialist | null) => {
        return deliverSpecialistReceipt({
            group: {
                origin,
                readAsset: readScopedDingtalkAsset,
                isPublicReport: id => isNativeResourceHubEnabled() && nativeResourceHubStore.isPublicGroupResource(id),
                sendGroupMarkdown: (target, title, text) => (target.personalOwnerAccountId ? personalBots : dingtalkBot).sendGroupMarkdown(target, title, text),
            },
            attachOrResumeSession: dingtalkBotBackend.attachOrResumeSession,
            postUserMessage: dingtalkBotBackend.postUserMessage,
            ownsSession: specialistRunner.ownsSession,
            acceptExisting: true,
            alreadyDelivered: async (sessionId, localId) => Boolean(await db.sessionMessage.findFirst({
                where: { sessionId, localId }, select: { id: true },
            })),
        }, run, specialist);
    };
    const sendReceipt = (run: import('./specialists/types').SpecialistRun, specialist: import('./specialists/types').DigitalSpecialist | null) => {
        if (run.dingtalkGroupReplyTarget ? run.status === 'needs_approval' : !run.sourceSessionId || !run.triggeredByAccountId) return;
        const item = { runId: run.id, status: run.status, approvalId: run.pendingApproval?.id };
        try {
            const dispatch = receiptQueue.record(JSON.stringify(item), item);
            void dispatch();
        } catch {
            console.warn('[specialists] receipt journal unavailable');
            void deliverReceipt(run, specialist).catch(() => console.warn('[specialists] source receipt unavailable'));
        }
    };
    const specialistRunner: SpecialistRouteDeps & {
        dispatchSpecialistSession: (input: Parameters<SpecialistRouteDeps['dispatchSpecialistSession']>[0] & {
            parentScope?: RuntimeScope;
        }) => ReturnType<SpecialistRouteDeps['dispatchSpecialistSession']>;
        stopSpecialistSession: NonNullable<SpecialistRouteDeps['stopSpecialistSession']>;
    } = {
        onRunUpdated: async run => {
            await Promise.all([dingtalkBot.updateRun(run), personalBots.updateRun(run)]);
        },
        countRunningChildren: async (spec, run) => {
            if (!spec.serviceAccountId || !run.sessionId) return 0;
            return db.session.count({ where: { accountId: spec.serviceAccountId, active: true, tag: { in: childSlots(run.sessionId) } } });
        },
        steerSession: async (spec, run, framed) => {
            const current = specialistStore.getSpecialist(spec.id);
            const accountId = current?.serviceAccountId;
            const sessionId = run.sessionId;
            if (!current?.enabled || !accountId || !sessionId || current.id !== run.specialistId
                || executionDigest(current) !== run.executionSnapshot?.executionDigest
                || specialistStore.getRun(run.id)?.status !== 'running') throw new Error('specialist_session_unavailable');
            await dingtalkBotBackend.postUserMessage({ accountId, sessionId, specialistRunId: run.id, record: {
                role: 'user', localKey: randomUUID(), content: { type: 'text', text: framed },
                meta: { intent: 'queue', sentFrom: 'specialist', displayText: '钉钉补充要求' },
            } });
        },
        loadSessionActivity: ids => db.session.findMany({
            where: { id: { in: ids } }, select: { id: true, active: true, lastActiveAt: true },
        }),
        resolveDingtalkGroupReplyTarget: sid => dingtalkBot.resolveDingtalkGroupReplyTarget(sid) ?? personalBots.resolveDingtalkGroupReplyTarget(sid),
        registerDingtalkGroupReceipt: (sid, target) => (target.personalOwnerAccountId ? personalBots : dingtalkBot).registerDingtalkGroupReceipt(sid, target),
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        loadAccount: async (userId, groupTarget) => {
            if (groupTarget) {
                const binding = await db.lmcDingtalkBinding.findUnique({
                    where: { accountId: userId }, select: { userId: true, corpId: true, offboardedAt: true },
                });
                const owner = groupTarget.personalOwnerAccountId;
                if (owner && (owner !== userId || !groupTarget.turnId || !(await personalBotAccess(owner))?.personalBot)) return null;
                const runtime = owner ? personalBotStore.runtime(owner, true) : resolveDingtalkRuntime();
                if (!runtime.botActive || !runtime.botAllowGroup || !runtime.botAllowedGroups.includes(groupTarget.conversationId)
                    || !isCurrentGroupBinding(binding, groupTarget.senderStaffId, runtime.credentials?.corpId || (owner ? binding?.corpId : undefined),
                        memberPolicyStore.isApprovalPending(userId))) return null;
            }
            const acct = await db.account.findUnique({
                where: { id: userId },
                select: { id: true, role: true, enabled: true, username: true, firstName: true, lastName: true },
            });
            if (!acct) return null;
            const fullName = [acct.firstName, acct.lastName]
                .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                .join(' ')
                .trim();
            return {
                id: acct.id,
                role: (multiAccountEnabled() ? acct.role : 'admin') as AccountRole,
                storedRole: acct.role as AccountRole,
                username: acct.username,
                enabled: acct.enabled,
                displayName: memberPolicyStore.getAdminNote(acct.id)?.trim() || fullName || acct.username?.trim() || acct.id.slice(0, 8),
            };
        },
        resolveOwnerDepartmentId: async id => (await resolveAccountDepartments([id])).get(id)?.topDeptId ?? null,
        loadAudienceContext: (accountId: string) => loadAccountAudienceContext(accountId),
        readKnowledgeSource: async (accountId, id) => {
            const row = await db.session.findFirst({ where: { id, accountId, account: { enabled: true } }, select: workFields });
            return row ? readWork(accountId, row) : null;
        },
        readBusinessSummary: async (accountId, id) => {
            const row = await db.session.findFirst({ where: { id, accountId },
                select: { tag: true, metadata: true, dataEncryptionKey: true } });
            if (!row?.dataEncryptionKey) return null;
            return businessSummary(row.tag, () => db.$transaction(tx => lmcAuth.withResourceKey(tx,
                { accountId, ownerKey: row.dataEncryptionKey!, keyMode: 'sealed' },
                key => decryptResourceJson(key, row.metadata))));
        },
        ownsSession: async (accountId: string, sessionId: string) => {
            const row = await db.session.findFirst({ where: { id: sessionId, accountId }, select: { id: true } });
            return Boolean(row);
        },
        listAccountNames: async (accountIds: string[]) => {
            if (accountIds.length === 0) return {};
            const rows = await db.account.findMany({
                where: { id: { in: accountIds } },
                select: { id: true, username: true, firstName: true, lastName: true },
            });
            const out: Record<string, string> = {};
            for (const row of rows) {
                const full = [row.firstName, row.lastName]
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .join(' ')
                    .trim();
                out[row.id] = memberPolicyStore.getAdminNote(row.id)?.trim() || full || row.username?.trim() || row.id.slice(0, 8);
            }
            return out;
        },
        listMachineNames: async (machineIds: string[]) => {
            if (machineIds.length === 0) return {};
            const rows = await db.machine.findMany({
                where: { id: { in: machineIds } },
                select: { id: true, accountId: true, metadata: true, dataEncryptionKey: true },
            });
            const out: Record<string, string> = {};
            for (const m of rows) {
                if (!m.dataEncryptionKey) {
                    out[m.id] = m.id.slice(0, 12);
                    continue;
                }
                try {
                    const meta = await db.$transaction((tx) =>
                        lmcAuth.withResourceKey(
                            tx,
                            { accountId: m.accountId, ownerKey: m.dataEncryptionKey!, keyMode: 'sealed' },
                            (key) => decryptResourceJson(key, m.metadata),
                        ),
                    ) as Record<string, unknown> | null;
                    const display = typeof meta?.displayName === 'string' && meta.displayName.trim()
                        ? meta.displayName.trim()
                        : (typeof meta?.host === 'string' && meta.host.trim() ? meta.host.trim() : m.id.slice(0, 12));
                    out[m.id] = display;
                } catch {
                    out[m.id] = m.id.slice(0, 12);
                }
            }
            return out;
        },
        listAdminOptions: async () => {
            const [machineRows, accountRows, knownDepts] = await Promise.all([
                db.machine.findMany({
                    ...(multiAccountEnabled() ? { where: { account: { role: 'admin', enabled: true } } } : {}),
                    select: { id: true, accountId: true, active: true, metadata: true, dataEncryptionKey: true },
                    orderBy: { updatedAt: 'desc' },
                    take: 60,
                }),
                db.account.findMany({
                    where: withHumanAccountWhere({ enabled: true }),
                    select: { id: true, username: true, firstName: true, lastName: true },
                    orderBy: { createdAt: 'asc' },
                    take: 300,
                }),
                listKnownDepartments().catch(() => []),
            ]);
            const deptsByAcct = await resolveAccountDepartments(accountRows.map((a) => a.id)).catch(() => null);
            const machines = await Promise.all(machineRows.map(async (m) => {
                let name = m.id.slice(0, 12);
                let defaultDirectory = '';
                const agents: Array<'claude' | 'codex' | 'agy'> = [];
                if (m.dataEncryptionKey) {
                    try {
                        const meta = await db.$transaction((tx) =>
                            lmcAuth.withResourceKey(
                                tx,
                                { accountId: m.accountId, ownerKey: m.dataEncryptionKey!, keyMode: 'sealed' },
                                (key) => decryptResourceJson(key, m.metadata),
                            ),
                        ) as Record<string, unknown> | null;
                        if (typeof meta?.displayName === 'string' && meta.displayName.trim()) name = meta.displayName.trim();
                        else if (typeof meta?.host === 'string' && meta.host.trim()) name = meta.host.trim();
                        if (typeof meta?.defaultWorkspaceDir === 'string' && meta.defaultWorkspaceDir.trim()) {
                            defaultDirectory = meta.defaultWorkspaceDir.trim();
                        } else if (typeof meta?.homeDir === 'string' && meta.homeDir.trim()) {
                            defaultDirectory = meta.homeDir.trim();
                        }
                        const avail = meta?.cliAvailability as Record<string, unknown> | undefined;
                        if (avail && typeof avail === 'object') {
                            if (avail.agy) agents.push('agy');
                            if (avail.claude) agents.push('claude');
                            if (avail.codex) agents.push('codex');
                        }
                    } catch { /* ignore */ }
                }
                const online = m.active === true || await hasOnlineMachineRpc(m.accountId, m.id, 'specialist-dispatch').catch(() => false);
                return {
                    id: m.id,
                    name,
                    online,
                    defaultDirectory,
                    agents: agents.length > 0 ? agents : (['agy', 'claude', 'codex'] as Array<'claude' | 'codex' | 'agy'>),
                };
            }));
            const members = accountRows.map((a) => {
                const full = [a.firstName, a.lastName]
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .join(' ')
                    .trim();
                return {
                    id: a.id,
                    displayName: memberPolicyStore.getAdminNote(a.id)?.trim() || full || a.username?.trim() || a.id.slice(0, 8),
                    department: deptsByAcct?.get(a.id)?.topDeptName ?? null,
                };
            });
            const departments = knownDepts.map((d) => ({ id: d.deptId, name: d.name }));
            const marketplaceItems = marketplaceStore
                .listPublishedTeamKnowledge({ accountId: '', role: 'admin', audienceCtx: null })
                .map((it) => ({ id: it.id, name: it.name, kind: it.kind }));
            return { machines, members, departments, marketplaceItems };
        },
        availableEngines: async (spec, run, child = false, candidate) => {
            const machine = await db.machine.findUnique({ where: { id: spec.execution.machineId },
                select: { id: true, accountId: true, active: true, dataEncryptionKey: true, metadata: true } });
            if (!machine?.dataEncryptionKey) return [];
            if (clusterBreakers.isTripped(machineBreakerKey(machine.id))
                || (!machine.active && !await hasOnlineMachineRpc(machine.accountId, machine.id, 'specialist-dispatch')
                    && !await hasOnlineMachineRpc(machine.accountId, machine.id, 'specialist-isolated-dispatch'))) {
                throw new Error('目标宿主机离线');
            }
            const meta = await db.$transaction(tx => lmcAuth.withResourceKey(tx,
                { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                key => decryptResourceJson(key, machine.metadata))) as { cliAvailability?: Record<string, boolean> } | null;
            let eligible = (child ? [spec.execution.agent] : dispatchEngines(spec.execution)).filter(engine =>
                (!candidate || candidate === engine) && meta?.cliAvailability?.[engine] === true && !clusterBreakers.isTripped(engineBreakerKey(machine.id, engine)));
            for (const id of new Set([spec.ownerAccountId, run.triggeredByAccountId].filter((id): id is string => !!id))) {
                const account = await specialistRunner.loadAccount(id);
                if (!account?.enabled || memberPolicyStore.isApprovalPending(id)) return [];
                if (account.role === 'admin') continue;
                eligible = await filterDispatchGrant(eligible, spec.execution.agent,
                    hasPrimaryDispatchGrant(spec, run, id), child, async candidates => {
                    const policy = resolveEffectiveMemberPolicy(id, account.role);
                    const allowed = machine.accountId === id ? candidates
                        : await db.$transaction(tx => resolveClusterMachineEngines(tx, account, machine));
                    return candidates.filter(engine => {
                        const primary = engine === spec.execution.agent;
                        if (!allowed?.includes(engine)) return false;
                        const modelMode = primary ? spec.execution.model : undefined;
                        if (policy.modelPolicy.allowedModels[engine]?.length && (!modelMode || modelMode === 'default')) return false;
                        try {
                            assertModelSelectionAllowed({ role: account.role, policy, engine, modelMode,
                                effortLevel: primary ? spec.execution.effort : undefined,
                                sessionRole: child ? 'worker' : 'interactive' });
                            return true;
                        } catch { return false; }
                    });
                });
            }
            return eligible;
        },
        loadDispatchMachine: async id => {
            const machine = await db.machine.findUnique({ where: { id }, select: { accountId: true } });
            return machine && {
                accountId: machine.accountId,
                cluster: clusterStore.getMachineMode(id) === 'cluster',
                supportsIsolation: () => hasOnlineMachineRpc(machine.accountId, id, 'specialist-isolated-dispatch'),
            };
        },
        listCreatorOptions: async (actor) => {
            const isAdmin = actor.role === 'admin';
            const canReviewPublish = isAdmin || actor.role === 'co_admin';
            const effectivePolicy = resolveEffectiveMemberPolicy(actor.id, actor.role);
            const clusterEnabled = isAdmin || effectivePolicy.clusterAccess.enabled === true;
            const poolAccess = !isAdmin && clusterEnabled
                ? await resolveAccountClusterPoolAccess(actor.id, actor.role) : null;
            const [personalRows, clusterRows, accountRows, knownDepts, audienceCtx] = await Promise.all([
                isAdmin
                    ? Promise.resolve([])
                    : db.machine.findMany({
                        where: { accountId: actor.id },
                        select: { id: true, accountId: true, active: true, metadata: true, dataEncryptionKey: true },
                        orderBy: { updatedAt: 'desc' },
                        take: 20,
                    }),
                clusterEnabled
                    ? db.machine.findMany({
                        ...(multiAccountEnabled() ? { where: { account: { role: 'admin', enabled: true } } } : {}),
                        select: { id: true, accountId: true, active: true, metadata: true, dataEncryptionKey: true },
                        orderBy: { updatedAt: 'desc' },
                        take: 60,
                    })
                    : Promise.resolve([]),
                db.account.findMany({
                    where: withHumanAccountWhere({ enabled: true }),
                    select: { id: true, username: true, firstName: true, lastName: true },
                    orderBy: { createdAt: 'asc' },
                    take: 300,
                }),
                listKnownDepartments().catch(() => []),
                isAdmin ? Promise.resolve(null) : loadAccountAudienceContext(actor.id).catch(() => null),
            ]);
            const deptsByAcct = await resolveAccountDepartments(accountRows.map((a) => a.id)).catch(() => null);
            const ownDeptInfo = deptsByAcct?.get(actor.id) ?? null;
            const ownDepartment = ownDeptInfo?.topDeptId && ownDeptInfo.topDeptName
                ? { id: ownDeptInfo.topDeptId, name: ownDeptInfo.topDeptName }
                : null;

            const describeMachineRow = async (
                m: { id: string; accountId: string; active: boolean; metadata: string; dataEncryptionKey: Uint8Array | null },
                ownership: 'personal' | 'cluster',
            ) => {
                let name = m.id.slice(0, 12);
                let defaultDirectory = '';
                const agents: Array<'claude' | 'codex' | 'agy'> = [];
                if (m.dataEncryptionKey) {
                    try {
                        const meta = await db.$transaction((tx) =>
                            lmcAuth.withResourceKey(
                                tx,
                                { accountId: m.accountId, ownerKey: m.dataEncryptionKey!, keyMode: 'sealed' },
                                (key) => decryptResourceJson(key, m.metadata),
                            ),
                        ) as Record<string, unknown> | null;
                        if (typeof meta?.displayName === 'string' && meta.displayName.trim()) name = meta.displayName.trim();
                        else if (typeof meta?.host === 'string' && meta.host.trim()) name = meta.host.trim();
                        if (typeof meta?.defaultWorkspaceDir === 'string' && meta.defaultWorkspaceDir.trim()) {
                            defaultDirectory = meta.defaultWorkspaceDir.trim();
                        } else if (typeof meta?.homeDir === 'string' && meta.homeDir.trim()) {
                            defaultDirectory = meta.homeDir.trim();
                        }
                        const avail = meta?.cliAvailability as Record<string, unknown> | undefined;
                        if (avail && typeof avail === 'object') {
                            if (avail.agy) agents.push('agy');
                            if (avail.claude) agents.push('claude');
                            if (avail.codex) agents.push('codex');
                        }
                    } catch { /* ignore */ }
                }
                const online = m.active === true || await hasOnlineMachineRpc(m.accountId, m.id, 'specialist-dispatch').catch(() => false);
                const detectedAgents = agents.length > 0 ? agents : (['agy', 'claude', 'codex'] as Array<'claude' | 'codex' | 'agy'>);
                const granted = ownership === 'cluster' && !isAdmin
                    ? await db.$transaction(tx => resolveClusterMachineEngines(tx, { ...actor, enabled: true }, m, { poolAccess }))
                    : detectedAgents;
                const effectiveAgents = detectedAgents.filter(ag => granted?.includes(ag));
                return {
                    id: m.id,
                    name,
                    online,
                    defaultDirectory: ownership === 'cluster' && !isAdmin ? 'specialist-workspace' : defaultDirectory,
                    agents: effectiveAgents,
                    ownership,
                    lockDirectory: ownership === 'cluster' && !isAdmin,
                };
            };

            const personalMachines = await Promise.all(personalRows.map((m) => describeMachineRow(m, 'personal')));
            const clusterMachines = (await Promise.all(clusterRows
                .filter(m => isAdmin || clusterStore.getMachineMode(m.id) === 'cluster')
                .map((m) => describeMachineRow(m, 'cluster'))))
                .filter((m) => isAdmin || m.agents.length > 0);
            const seenMachineIds = new Set<string>();
            const machines = [...personalMachines, ...clusterMachines].filter((m) => {
                if (seenMachineIds.has(m.id)) return false;
                seenMachineIds.add(m.id);
                return true;
            });

            const members = accountRows
                .filter((a) => isAdmin || (ownDepartment !== null && deptsByAcct?.get(a.id)?.topDeptId === ownDepartment.id))
                .map((a) => {
                    const full = [a.firstName, a.lastName]
                        .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                        .join(' ')
                        .trim();
                    return {
                        id: a.id,
                        displayName: memberPolicyStore.getAdminNote(a.id)?.trim() || full || a.username?.trim() || a.id.slice(0, 8),
                        department: deptsByAcct?.get(a.id)?.topDeptName ?? null,
                    };
                });
            const departments = isAdmin
                ? knownDepts.map((d) => ({ id: d.deptId, name: d.name }))
                : (ownDepartment ? [ownDepartment] : []);
            // The service allowlist can activate an item independently of subscriptions.
            // Restrict it to visible team items without a disabled policy or a missing grant.
            const marketplaceItems = marketplaceStore.getView(actor.id, actor.role, audienceCtx).items
                .filter(it => (it.scope === 'team' || it.id === 'nowledge-mem' || it.id === 'lmc')
                    && it.policy !== 'disabled' && it.lockReason !== 'admin_grant_required'
                    && !(it.locked && !it.enabled) && (isAdmin || it.audienceMatched !== false))
                .map((it) => ({ id: it.id, name: it.name, kind: it.kind }));
            return { isAdmin, canReviewPublish, ownDepartment, machines, members, departments, marketplaceItems };
        },
        listReviewerAccountIds: async () => {
            const rows = await db.account.findMany({
                where: withHumanAccountWhere({ enabled: true, role: { in: ['admin', 'co_admin'] } }),
                select: { id: true },
                take: 50,
            });
            return rows.map((r) => r.id);
        },
        onPublishReviewRequested: async ({ specialist, requesterName, recipientAccountIds }) => {
            if (recipientAccountIds.length === 0) return;
            notificationInboxStore.appendMany(recipientAccountIds.map((rid) => ({
                accountId: rid,
                kind: 'specialist_approval' as const,
                title: `数字员工公开申请待审批：${specialist.name}`,
                body: `${requesterName} 申请将数字员工「${specialist.name}（${specialist.role}）」设为全员公开，请前往能力市场 → 数字员工或自动化中心审批。`,
                statusBadge: '待审批',
                target: { type: 'specialist' as const, id: specialist.id },
            })));
            notifyInboxChanged(recipientAccountIds);
            const descriptor = buildSpecialistPublishCard({ ...specialist, requesterName });
            descriptor.isPending = () => {
                const current = specialistStore.getSpecialist(specialist.id);
                return current?.publishReview?.status === 'pending' && current.updatedAt === specialist.updatedAt;
            };
            if (!descriptor.isPending()) return;
            await dingtalkApprovalCards.markTargetPrefixResolved('specialist_publish:' + specialist.id,
                '申请已更新，请核对最新版本', null, descriptor.targetKey);
            await sendReviewCards(recipientAccountIds, descriptor, '[前往 Yulor 审批](' + origin + ')');
            if (!descriptor.isPending()) await dingtalkApprovalCards.markTargetResolved(descriptor.targetKey, '申请已处理或更新');
        },
        onPublishReviewResolved: async ({ specialist, decision, reviewerName, note }) => {
            const approved = decision === 'approve';
            void dingtalkApprovalCards.markTargetPrefixResolved('specialist_publish:' + specialist.id,
                reviewerName + (approved ? ' 已批准公开' : ' 已退回申请'), specialist.publishReview?.reviewedByAccountId ?? null).catch(() => {});
            notificationInboxStore.appendMany([{
                accountId: specialist.ownerAccountId,
                kind: 'specialist_approval' as const,
                title: approved
                    ? `数字员工「${specialist.name}」已获准全员公开`
                    : `数字员工「${specialist.name}」全员公开申请已退回`,
                body: `${reviewerName}${approved ? '已批准全员公开' : '已退回全员公开申请'}${note ? `：${note}` : '。'}`,
                statusBadge: approved ? '已公开' : '已退回',
                target: { type: 'specialist' as const, id: specialist.id },
            }]);
            notifyInboxChanged([specialist.ownerAccountId]);
        },
        ensureServiceAccount: async (specialist) => ensureSpecialistServiceAccount(specialist),
        syncServiceAccount: async (specialist) => syncSpecialistServiceAccountProfile(specialist),
        resolveAllowedItemServerNames: (itemIds) => marketplaceStore.resolveMcpServerNames(itemIds),
        dispatchSpecialistSession: async ({
            specialist, run, prompt, title, onSessionPrepared, parentScope,
        }: Parameters<SpecialistRouteDeps['dispatchSpecialistSession']>[0] & { parentScope?: RuntimeScope }) => {
            const machine = await db.machine.findUnique({
                where: { id: specialist.execution.machineId },
                include: { account: { select: { role: true, enabled: true } } },
            });
            if (!machine) return { ok: false, error: '目标执行宿主机不存在' };
            if (parentScope && !canUseChildMachine(machine, machine.id, specialist.ownerAccountId, parentScope.machineId)) {
                throw new AccessError(403, 'child_machine_forbidden', '目标设备未获专员负责人授权');
            }
            const allowedPersonalOwnerMachine = machine.account?.enabled === true
                && machine.accountId === specialist.ownerAccountId
                && isOwnerExclusiveSpecialist(specialist);
            if (multiAccountEnabled() && (!machine.account?.enabled || (machine.account.role !== 'admin' && !allowedPersonalOwnerMachine))) {
                return { ok: false, error: '数字专员仅允许调度到主管理员纳管的集群宿主机，或负责人本人的专属个人设备' };
            }
            if (!machine.dataEncryptionKey) return { ok: false, error: '目标执行宿主机密钥版本较旧' };
            let target;
            try {
                target = await sharedMachineTarget(machine.accountId, specialist.execution.machineId);
            } catch {
                return { ok: false, error: '目标执行宿主机当前离线或 Agent 未连接' };
            }

            const { isolated, managedDirectory, adminExclusive } = await specialistWorkspacePolicy(specialistRunner, specialist, machine, run.triggeredByAccountId, run);
            const sharedLead = sharedLeadAudience(specialist.audience) && (parentScope || specialist.execution.allowChildWorkers);
            if (sharedLead && (!isolated || clusterStore.getMachineMode(machine.id) !== 'cluster'
                || machine.id !== run.executionSnapshot?.machineId || machine.account.role !== 'admin')) {
                return { ok: false, error: '请为共享主专员绑定支持隔离的集群设备' };
            }
            if (isolated && (run.executionSnapshot?.inheritMember || run.executionSnapshot?.allowChildWorkers || sharedLead)
                && !await hasOnlineMachineRpc(machine.accountId, machine.id, 'specialist-run-cleanup')) {
                return { ok: false, error: '请升级 Agent 后再使用按次隔离的专员工作区' };
            }
            if (isolated && !await hasOnlineMachineRpc(machine.accountId, machine.id, 'specialist-isolated-dispatch')) {
                return { ok: false, error: '请升级 Agent 并启用数字员工隔离工作区后重试' };
            }
            if (!parentScope && specialistStore.roomBinding(run.id)
                && !await hasOnlineMachineRpc(machine.accountId, machine.id, 'specialist-collab-room')) {
                return { ok: false, error: '请升级 Agent 至 1.2.372 或更高版本后使用项目协同房间' };
            }
            // Provision (or reconcile) dedicated non-human service account owning this specialist's sessions.
            const workerRpc = isolated ? 'specialist-isolated-worker-dispatch' : 'specialist-worker-dispatch';
            if ((parentScope || specialist.execution.allowChildWorkers) && !await hasOnlineMachineRpc(machine.accountId, machine.id, workerRpc)) {
                return { ok: false, error: '目标设备需升级 Agent 后才能接收专员执行节点' };
            }
            if (parentScope && !specialist.serviceAccountId) {
                throw new AccessError(403, 'specialist_session_revoked', '专员账号绑定已失效');
            }
            const svc = parentScope
                ? { accountId: specialist.serviceAccountId!, username: specialistServiceUsername(specialist.id) }
                : await ensureSpecialistServiceAccount(specialist);
            if (specialist.serviceAccountId !== svc.accountId) {
                try {
                    specialistStore.setSpecialistServiceAccountId(specialist.id, svc.accountId);
                } catch { /* best-effort persistence */ }
            }

            let machineHost = machine.id.slice(0, 12);
            try {
                const mMeta = await db.$transaction((tx) =>
                    lmcAuth.withResourceKey(
                        tx,
                        { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, machine.metadata),
                    ),
                ) as Record<string, unknown> | null;
                if (typeof mMeta?.host === 'string' && mMeta.host.trim()) machineHost = mMeta.host.trim();
            } catch { /* best-effort host label */ }

            // Pre-create the E2EE Session owned by the specialist's dedicated service account,
            // grant read-only access to owner / approvers / dispatching member / admins, and mint
            // a single-session specialist-service runtime credential.
            const sessionKey = randomBytes(32);
            let createdSessionId: string | null = null;
            let mintedSessionToken: string | null = null;
            let specialistRuntime: z.infer<typeof SharedRuntimeSchema>;
            const cleanupFailedSession = async () => {
                if (mintedSessionToken) await lmcAuth.invalidateToken(mintedSessionToken).catch(() => {});
                if (createdSessionId) {
                    if (parentScope) {
                        await retireChildWorker(svc.accountId, parentScope.sessionId, createdSessionId, machine.id);
                    } else {
                        specialistStore.clearPreboundRunSession(run.id, createdSessionId);
                        await cleanupChildWorkers(createdSessionId).catch(() => {});
                    }
                    await db.lmcResourcePolicy.deleteMany({ where: { kind: 'session', resourceId: createdSessionId } }).catch(() => {});
                    await db.session.deleteMany({ where: { id: createdSessionId, accountId: svc.accountId, seq: 0 } }).catch(() => {});
                }
            };

            try {
                const initialMetadata: Record<string, unknown> = {
                    path: isolated ? 'specialist-workspace' : specialist.execution.directory,
                    host: machineHost,
                    machineId: machine.id,
                    name: title,
                    flavor: specialist.execution.agent,
                    ...(parentScope ? { orchestration: {
                        role: 'worker', hub: { sessionId: parentScope.sessionId, boundAt: Date.now(), by: 'auto' },
                    } } : {}),
                    specialist: {
                        specialistId: specialist.id,
                        runId: run.id,
                        name: specialist.name,
                        role: specialist.role,
                        serviceAccountId: svc.accountId,
                        ...(!parentScope && run.sourceSessionId ? { sourceSessionId: run.sourceSessionId } : {}),
                        ...(!parentScope && run.triggeredByAccountId ? { triggeredByAccountId: run.triggeredByAccountId } : {}),
                    },
                };
                if (parentScope) await reconcileChildSlots(parentScope.sessionId);
                const prepared = await accessTransaction(async (tx) => {
                    let tag = `specialist:${run.id}`;
                    if (parentScope) {
                        const current = await requireLeadRun(parentScope, svc.accountId, tx);
                        const host = await tx.machine.findUnique({ where: { id: machine.id },
                            select: { accountId: true, account: { select: { role: true, enabled: true } } } });
                        if (current.spec.ownerAccountId !== specialist.ownerAccountId || current.spec.execution.directory !== specialist.execution.directory
                            || (sharedLeadAudience(current.spec.audience) && (machine.id !== current.spec.execution.machineId
                                || clusterStore.getMachineMode(machine.id) !== 'cluster' || !isolated))
                            || host?.accountId !== machine.accountId
                            || !canUseChildMachine(host, machine.id, current.spec.ownerAccountId, parentScope.machineId)) {
                            throw new AccessError(403, 'child_machine_forbidden', '执行环境授权已变更');
                        }
                        const occupied = await tx.session.findMany({
                            where: { accountId: svc.accountId, tag: { in: childSlots(parentScope.sessionId) } }, select: { tag: true },
                        });
                        tag = reserveChildSlot(parentScope.sessionId, occupied.map(row => row.tag));
                    }
                    const delegation = parentScope
                        ? { specialistChildWorker: true as const, parentSessionId: parentScope.sessionId }
                        : specialist.execution.allowChildWorkers && await canMintLead(specialistStore.getSpecialist(specialist.id), run, tx)
                            ? { allowChildWorkers: true as const } : {};
                    const ownerWrappedKey = new Uint8Array(await lmcAuth.wrapNewResourceKey(tx, svc.accountId, sessionKey));
                    const session = await tx.session.create({
                        data: {
                            accountId: svc.accountId,
                            tag,
                            metadata: encryptResourceJson(sessionKey, initialMetadata),
                            metadataVersion: 1,
                            dataEncryptionKey: ownerWrappedKey,
                            active: false,
                        },
                    });

                    // Inherited transcripts can contain caller data. Do not give approvers a session key.
                    const viewerIds = new Set<string>(run.executionSnapshot?.inheritMember ? []
                        : parentScope ? [specialist.ownerAccountId] : [specialist.ownerAccountId, ...specialist.approverAccountIds]);
                    if (!parentScope && run.triggeredByAccountId) viewerIds.add(run.triggeredByAccountId);
                    const admins = await tx.account.findMany({
                        where: withHumanAccountWhere({ enabled: true, role: 'admin' }),
                        select: { id: true },
                        take: 50,
                    });
                    for (const a of admins) viewerIds.add(a.id);
                    viewerIds.delete(svc.accountId);

                    const viewerEnvelopes: Array<{ accountId: string; keyEnvelope: Uint8Array<ArrayBuffer> }> = [];
                    if (viewerIds.size > 0) {
                        const validViewers = await tx.account.findMany({
                            where: withHumanAccountWhere({ id: { in: [...viewerIds] }, enabled: true }),
                            select: { id: true },
                        });
                        for (const v of validViewers) {
                            try {
                                const wrapped = await lmcAuth.rewrapResourceKey(
                                    tx,
                                    { accountId: svc.accountId, ownerKey: ownerWrappedKey, keyMode: 'sealed' },
                                    v.id,
                                );
                                viewerEnvelopes.push({ accountId: v.id, keyEnvelope: new Uint8Array(wrapped) });
                            } catch { /* best-effort per viewer */ }
                        }
                    }
                    if (viewerEnvelopes.length > 0) {
                        const policy = await tx.lmcResourcePolicy.create({
                            data: {
                                kind: 'session',
                                resourceId: session.id,
                                ownerAccountId: svc.accountId,
                                version: 1,
                                adminManaged: true,
                            },
                        });
                        for (const env of viewerEnvelopes) {
                            await tx.lmcResourceGrant.create({
                                data: {
                                    policyId: policy.id,
                                    accountId: env.accountId,
                                    actions: ['read'],
                                    keyEnvelope: env.keyEnvelope,
                                },
                            });
                        }
                    }

                    const token = await lmcAuth.createSessionToken(tx, svc.accountId, session.id, machine.id, {
                        ...delegation,
                        specialistService: true,
                        specialistId: specialist.id,
                        specialistRunId: run.id,
                    });
                    const publicKey = await lmcAuth.resourcePublicKey(tx, svc.accountId);
                    return { sessionId: session.id, token, publicKey, delegation };
                });
                createdSessionId = prepared.sessionId;
                mintedSessionToken = prepared.token;
                specialistRuntime = specialistRuntimeSchema.parse({
                    ...prepared.delegation,
                    ...(!parentScope && run.executionSnapshot?.inheritMember && run.triggerKind === 'manual'
                        && run.triggeredByAccountId && !run.dingtalkGroupReplyTarget ? { specialistMemberRun: true } : {}),
                    ...specialistToolchainGrant({ adminExclusive, isolated }, run, svc.username),
                    ...(isolated ? { project: specialist.id, managedDirectory } : {}),
                    ...(!parentScope && specialist.isHrSpecialist && run.executionSnapshot?.hrAtDispatch
                        && run.triggerKind === 'manual' && run.triggeredByAccountId ? { isHrSpecialist: true } : {}),
                    sessionId: prepared.sessionId,
                    accountId: svc.accountId,
                    accountUsername: svc.username,
                    machineId: machine.id,
                    engine: specialist.execution.agent,
                    ...(specialist.execution.model ? { modelMode: specialist.execution.model } : {}),
                    ...(specialist.execution.effort ? { effortLevel: specialist.execution.effort } : {}),
                    permissionMode: specialist.execution.permissionMode,
                    token: prepared.token,
                    key: Buffer.from(sessionKey).toString('base64'),
                    publicKey: prepared.publicKey,
                    resume: false,
                    seq: 0,
                    metadata: initialMetadata,
                    specialistService: true,
                    specialistId: specialist.id,
                    specialistRunId: run.id,
                });
            } catch (error) {
                await cleanupFailedSession();
                throw error;
            } finally {
                sessionKey.fill(0);
            }

            // Pre-bind run.sessionId BEFORE emitting dispatch RPC so startup /runtime/:id/start & /authorize succeed.
            let prebound: boolean;
            try {
                prebound = parentScope
                    ? await requireLeadRun(parentScope, svc.accountId).then(() => true, () => false)
                    : onSessionPrepared
                        ? await onSessionPrepared(createdSessionId!)
                        : Boolean(specialistStore.prebindRunSession(run.id, createdSessionId!));
            } catch (error) {
                await cleanupFailedSession();
                throw error;
            }
            if (!prebound) {
                await cleanupFailedSession();
                return { ok: false, error: '专员任务在启动前已取消或结束' };
            }

            const payload = {
                directory: isolated ? 'specialist-workspace' : specialist.execution.directory,
                agent: specialist.execution.agent,
                ...(specialist.execution.model ? { modelMode: specialist.execution.model } : {}),
                ...(specialist.execution.effort ? { effortLevel: specialist.execution.effort } : {}),
                useWorktree: !isolated && specialist.execution.useWorktree,
                permissionMode: specialist.execution.permissionMode,
                title,
                prompt,
                specialistId: specialist.id,
                specialistName: specialist.name,
                runId: run.id,
                allowedMarketplaceItemIds: specialist.execution.allowedMarketplaceItemIds,
                specialistRuntime,
            };
            let encryptedParams: string;
            try {
                encryptedParams = await db.$transaction((tx) =>
                    lmcAuth.withResourceKey(
                        tx,
                        { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                        (key) => encryptResourceJson(key, payload),
                    ),
                );
            } catch {
                await cleanupFailedSession();
                return { ok: false, error: '加密专员派发指令失败' };
            }
            // An acknowledgement can be lost after the daemon registered the session.
            // Never replay uncertain work, including when the live-state lookup fails.
            const alreadyStarted = async () => {
                if (parentScope || !createdSessionId) return false;
                const latest = specialistStore.getRun(run.id);
                if (latest?.sessionId !== createdSessionId) return false;
                if (latest.status !== 'queued') return true;
                const row = await db.session.findUnique({ where: { id: createdSessionId },
                    select: { active: true, seq: true } }).catch(() => undefined);
                return row === undefined || !!row?.active || !!row?.seq;
            };
            let raw: unknown;
            try {
                // Exceed daemon's 90s session registration window so slow starts don't mark failed while still running.
                raw = await target.timeout(100_000).emitWithAck('rpc-request', {
                    method: `${machine.id}:${parentScope ? workerRpc : isolated ? 'specialist-isolated-dispatch' : 'specialist-dispatch'}`,
                    params: encryptedParams,
                });
            } catch {
                if (await alreadyStarted()) return { ok: true, sessionId: createdSessionId! };
                await cleanupFailedSession();
                return { ok: false, error: '目标执行宿主机派发超时' };
            }
            if (typeof raw !== 'string') {
                await cleanupFailedSession();
                return { ok: false, error: '目标宿主机 Agent 版本较旧，请升级至最新 Agent 后再试' };
            }
            let decoded: { ok?: boolean; sessionId?: string; directory?: string; error?: string } | null;
            try {
                decoded = (await db.$transaction((tx) =>
                    lmcAuth.withResourceKey(
                        tx,
                        { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, raw),
                    ),
                )) as typeof decoded;
            } catch {
                await cleanupFailedSession();
                return { ok: false, error: '解密宿主机派发回执失败' };
            }
            const returnedSessionId = typeof decoded?.sessionId === 'string' ? decoded.sessionId.trim() : '';
            if (!decoded || decoded.ok !== true || !returnedSessionId || returnedSessionId !== createdSessionId) {
                if (!returnedSessionId && await alreadyStarted()) return { ok: true, sessionId: createdSessionId! };
                if (!parentScope && returnedSessionId && returnedSessionId !== createdSessionId) {
                    // Stop unintended stray host-owned session spawned by an incompatible legacy Agent.
                    try {
                        const stopEncrypted = await db.$transaction((tx) =>
                            lmcAuth.withResourceKey(
                                tx,
                                { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                                (key) => encryptResourceJson(key, { sessionId: returnedSessionId }),
                            ),
                        );
                        void target.timeout(10_000).emitWithAck('rpc-request', {
                            method: `${specialist.execution.machineId}:specialist-stop`,
                            params: stopEncrypted,
                        }).catch(() => {});
                    } catch { /* best-effort stray cleanup */ }
                }
                await cleanupFailedSession();
                return {
                    ok: false,
                    error: decoded?.error || (returnedSessionId && returnedSessionId !== createdSessionId
                        ? '目标宿主机 Agent 版本不兼容专员独立服务账号，请升级至最新 Agent（>= 1.2.358）'
                        : '宿主机未返回有效专员会话'),
                };
            }
            if (parentScope && !await requireLeadRun(parentScope, svc.accountId).then(() => true, () => false)) {
                await cleanupFailedSession();
                return { ok: false, error: '主专员任务已结束或授权已撤销' };
            }
            return { ok: true, sessionId: createdSessionId, directory: typeof decoded.directory === 'string' ? decoded.directory : undefined };
        },
        continueSpecialistSession: async ({ specialist, run, reuseRunId, machineId, allowedMarketplaceItemIds, permissionMode, sessionId, prompt, title }) => {
            // Only pre-delivery failures can safely close an approved run. Keep the
            // separate reuse protocol's cold-start permission tied to its own checks.
            const unsent = (error?: string) => ({ ok: false, error, retryCold: !reuseRunId });
            const machine = await db.machine.findUnique({
                where: { id: machineId },
                include: { account: { select: { role: true, enabled: true } } },
            });
            if (!machine || !machine.dataEncryptionKey) return unsent('目标宿主机不可用');
            const allowedPersonalOwnerMachine = Boolean(
                specialist
                && machine.account?.enabled === true
                && machine.accountId === specialist.ownerAccountId
                && isOwnerExclusiveSpecialist(specialist),
            );
            if (multiAccountEnabled() && (!machine.account?.enabled || (machine.account.role !== 'admin' && !allowedPersonalOwnerMachine))) {
                return unsent('目标宿主机不在允许的执行范围内');
            }
            let target;
            try {
                target = await sharedMachineTarget(machine.accountId, machineId);
            } catch {
                return unsent('目标执行宿主机当前离线');
            }

            if (specialistStore.roomBinding(run.id)
                && !await hasOnlineMachineRpc(machine.accountId, machine.id, 'specialist-collab-room')) {
                return unsent('请升级 Agent 至 1.2.372 或更高版本后继续项目协同房间任务');
            }
            // If this session belongs to a dedicated specialist service account, include a fresh
            // specialist runtime credential so the daemon can deliver the prompt (or wake a dormant
            // session) cleanly under the specialist's own service account.
            let specialistRuntime: z.infer<typeof SharedRuntimeSchema> | undefined;
            if (!specialist?.enabled || run.sessionId !== sessionId) return unsent('数字员工会话已失效');
            const policy = await specialistWorkspacePolicy(specialistRunner, specialist, machine, run.triggeredByAccountId, run)
                .catch(() => null);
            if (!policy) return unsent('数字员工工作区授权校验失败');
            const { isolated, managedDirectory, adminExclusive } = policy;
            const sharedLead = specialist.execution.allowChildWorkers && sharedLeadAudience(specialist.audience);
            if (sharedLead && (!isolated || clusterStore.getMachineMode(machine.id) !== 'cluster'
                || machine.id !== run.executionSnapshot?.machineId || machine.account.role !== 'admin')) return unsent();
            if (specialist.execution.allowChildWorkers && !await hasOnlineMachineRpc(machine.accountId, machine.id,
                isolated ? 'specialist-isolated-worker-dispatch' : 'specialist-worker-dispatch')) {
                return unsent('目标设备需升级 Agent 后才能续跑主专员');
            }
            const continuationRpc = reuseRunId ? 'specialist-reuse' : isolated ? 'specialist-isolated-continue' : 'specialist-continue';
            if (reuseRunId && (isolated || specialist.execution.useWorktree
                || !await hasOnlineMachineRpc(machine.accountId, machineId, continuationRpc)
                || !await hasOnlineMachineRpc(machine.accountId, machineId, 'specialist-reuse-status'))) {
                return { ok: false, retryCold: true };
            }
            if (isolated && (sharedLead || run.executionSnapshot?.allowChildWorkers || run.executionSnapshot?.inheritMember)
                && !await hasOnlineMachineRpc(machine.accountId, machineId, 'specialist-run-cleanup')) {
                return unsent('请升级 Agent 后再使用按次隔离的专员工作区');
            }
            if (isolated && !await hasOnlineMachineRpc(machine.accountId, machineId, 'specialist-isolated-continue')) {
                return unsent('请升级 Agent 并启用数字员工隔离工作区后重试');
            }
            let mintedContinueToken: string | null = null;
            const sessionRow = await db.session.findUnique({
                where: { id: sessionId },
                include: { account: { select: { id: true, username: true, enabled: true } } },
            });
            if (reuseRunId && (sessionRow?.tag !== 'specialist:' + reuseRunId || !sessionRow.dataEncryptionKey
                || !sessionRow.account.enabled || sessionRow.accountId !== specialist.serviceAccountId
                || sessionRow.account.username !== specialistServiceUsername(specialist.id)
                || await hasLiveWorkerRunner(sessionRow.accountId, sessionId)
                || await db.session.count({ where: { accountId: sessionRow.accountId, tag: { in: childSlots(sessionId) } } }))) {
                return { ok: false, retryCold: true };
            }
            if (!sessionRow) return unsent('专员会话不存在');
            if (isolated && (!sessionRow.dataEncryptionKey || !sessionRow.account.enabled || sessionRow.accountId !== specialist.serviceAccountId
                || sessionRow.account.username !== specialistServiceUsername(specialist.id))) return unsent('隔离会话身份校验失败');
            if (reuseRunId && sessionRow) await lmcAuth.revokeSpecialistSessionTokens(sessionRow.accountId, sessionId, reuseRunId);
            if (sessionRow?.dataEncryptionKey && sessionRow.account?.enabled && isSpecialistServiceUsername(sessionRow.account.username)) {
                specialistRuntime = await accessTransaction(async (tx) => {
                    const delegation = specialist?.serviceAccountId === sessionRow.accountId && run.sessionId === sessionId
                        && await canMintLead(specialist, run, tx) ? { allowChildWorkers: true as const } : {};
                    const publicKey = await lmcAuth.resourcePublicKey(tx, sessionRow.accountId);
                    return lmcAuth.withResourceKey(
                        tx,
                        { accountId: sessionRow.accountId, ownerKey: sessionRow.dataEncryptionKey!, keyMode: 'sealed' },
                        async (key) => {
                            const decryptedMeta = (decryptResourceJson(key, sessionRow.metadata) as Record<string, unknown> | null) ?? {};
                            if (reuseRunId) {
                                const prior = decryptedMeta.specialist as Record<string, unknown> | undefined;
                                if (prior?.runId !== reuseRunId || prior.specialistId !== specialist.id
                                    || (prior.serviceAccountId !== undefined && prior.serviceAccountId !== sessionRow.accountId)
                                    || decryptedMeta.machineId !== machine.id
                                    || decryptedMeta.flavor !== (run.executionSnapshot?.dispatchedAgent ?? specialist.execution.agent)) throw new Error('Specialist identity changed');
                                const nativeId = decryptedMeta.flavor === 'codex' ? decryptedMeta.codexThreadId
                                    : decryptedMeta.flavor === 'claude' ? decryptedMeta.claudeSessionId : decryptedMeta.agyConversationId;
                                if (decryptedMeta.path !== specialist.execution.directory
                                    || typeof nativeId !== 'string' || !nativeId.trim()) return undefined;
                                decryptedMeta.specialist = { ...prior, runId: run.id, sourceSessionId: run.sourceSessionId };
                                decryptedMeta.name = title;
                                delete decryptedMeta.orchestration;
                                delete decryptedMeta.delegationLedger;
                                const current = specialistStore.getSpecialist(specialist.id);
                                const live = specialistStore.getRun(run.id);
                                if (!current?.enabled || current.serviceAccountId !== sessionRow.accountId
                                    || executionDigest(current) !== run.executionSnapshot?.executionDigest
                                    || live?.status !== 'queued' || live.sessionId !== sessionId) throw new Error('Continuation expired');
                                const claimed = await tx.session.updateMany({
                                    where: { id: sessionId, accountId: sessionRow.accountId, tag: 'specialist:' + reuseRunId,
                                        metadataVersion: sessionRow.metadataVersion },
                                    data: { tag: 'specialist:' + run.id, metadata: encryptResourceJson(key, decryptedMeta),
                                        metadataVersion: { increment: 1 } },
                                });
                                if (claimed.count !== 1) throw new Error('Continuation already claimed');
                            }
                            const token = await lmcAuth.createSessionToken(tx, sessionRow.accountId, sessionRow.id, machine.id, {
                                ...delegation,
                                specialistService: true,
                                specialistId: specialist?.id ?? run.specialistId,
                                specialistRunId: run.id,
                            });
                            mintedContinueToken = token;
                            const flavor = decryptedMeta.flavor === 'claude' || decryptedMeta.flavor === 'codex' || decryptedMeta.flavor === 'agy'
                                ? decryptedMeta.flavor
                                : (run.executionSnapshot?.dispatchedAgent ?? specialist?.execution.agent ?? 'agy');
                            return specialistRuntimeSchema.parse({
                                ...delegation,
                                ...(run.executionSnapshot?.inheritMember && run.triggerKind === 'manual'
                                    && run.triggeredByAccountId && !run.dingtalkGroupReplyTarget && run.sessionId === sessionRow.id
                                    && specialist.serviceAccountId === sessionRow.accountId ? { specialistMemberRun: true } : {}),
                                ...(specialist?.enabled && specialist.isHrSpecialist && run.executionSnapshot?.hrAtDispatch
                                    && run.triggerKind === 'manual' && run.triggeredByAccountId && run.sessionId === sessionRow.id
                                    && specialist.serviceAccountId === sessionRow.accountId ? { isHrSpecialist: true } : {}),
                                ...(specialist.serviceAccountId === sessionRow.accountId
                                    ? specialistToolchainGrant({ adminExclusive, isolated }, run, sessionRow.account.username) : {}),
                                ...(isolated ? { project: specialist.id, managedDirectory } : {}),
                                sessionId: sessionRow.id,
                                accountId: sessionRow.accountId,
                                accountUsername: sessionRow.account.username ?? undefined,
                                machineId: machine.id,
                                engine: flavor,
                                ...(specialist?.execution.agent === flavor && specialist.execution.model ? { modelMode: specialist.execution.model } : {}),
                                ...(specialist?.execution.agent === flavor && specialist.execution.effort ? { effortLevel: specialist.execution.effort } : {}),
                                permissionMode,
                                token,
                                key: Buffer.from(key).toString('base64'),
                                publicKey,
                                resume: true,
                                seq: sessionRow.seq,
                                metadata: decryptedMeta,
                                specialistService: true,
                                specialistId: specialist?.id ?? run.specialistId,
                                specialistRunId: run.id,
                            });
                        },
                    );
                });
            }

            if (reuseRunId && !specialistRuntime) return { ok: false, retryCold: true };
            const failedContinuation = async (error: string, sent = true) => {
                const token = mintedContinueToken;
                if (reuseRunId && sessionRow && token) {
                    return recoverSpecialistReuse(sessionRow, run.id, error, {
                        stillQueued: () => {
                            const latest = specialistStore.getRun(run.id);
                            return latest?.sessionId === sessionId && latest.status === 'queued';
                        },
                        revoke: () => lmcAuth.revokeSpecialistSessionTokens(sessionRow.accountId, sessionId, run.id),
                        restore: input => db.session.updateMany(input),
                        status: async () => {
                            if (!sent) return { ok: true, exited: true };
                            const resource = { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' as const };
                            const params = await db.$transaction(tx => lmcAuth.withResourceKey(tx, resource,
                                key => encryptResourceJson(key, { sessionId, runId: run.id })));
                            const raw = await target.timeout(10_000).emitWithAck('rpc-request', {
                                method: machineId + ':specialist-reuse-status', params,
                            });
                            if (typeof raw !== 'string') return null;
                            return db.$transaction(tx => lmcAuth.withResourceKey(tx, resource, key =>
                                decryptResourceJson(key, raw) as { ok?: boolean; delivered?: boolean; exited?: boolean } | null));
                        },
                    });
                }
                // A lost ACK or unreadable response does not prove that the host
                // rejected the prompt. The running specialist may need this token.
                if (sent) return { ok: false, error };
                if (token) await lmcAuth.invalidateToken(token).catch(() => {});
                return unsent(error);
            };

            let encryptedParams: string;
            try {
                encryptedParams = await db.$transaction((tx) =>
                    lmcAuth.withResourceKey(
                        tx,
                        { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                        (key) => encryptResourceJson(key, {
                            sessionId,
                            prompt,
                            title,
                            specialistId: specialist?.id ?? run.specialistId,
                            runId: run.id,
                            permissionMode,
                            allowedMarketplaceItemIds,
                            ...(specialistRuntime ? { specialistRuntime } : {}),
                            ...(reuseRunId ? { reuseRunId } : {}),
                        }),
                    ),
                );
            } catch {
                return failedContinuation('加密专员续跑指令失败', false);
            }
            try {
                const raw = await target.timeout(reuseRunId ? 110_000 : 30_000).emitWithAck('rpc-request', {
                    method: `${machineId}:${continuationRpc}`,
                    params: encryptedParams,
                });
                if (typeof raw !== 'string') {
                    return failedContinuation('宿主机未响应继续指令');
                }
                const decoded = (await db.$transaction((tx) =>
                    lmcAuth.withResourceKey(
                        tx,
                        { accountId: machine.accountId, ownerKey: machine.dataEncryptionKey!, keyMode: 'sealed' },
                        (key) => decryptResourceJson(key, raw),
                    ),
                )) as { ok?: boolean; error?: string; sessionId?: string } | null;
                if (decoded?.ok !== true || (reuseRunId && decoded.sessionId !== sessionId)) {
                    // The daemon can also return ok=false after a local delivery
                    // timeout. Only explicit preflight rejections prove non-delivery.
                    const rejected = !reuseRunId && decoded?.ok === false && [
                        'sessionId and prompt are required.',
                        'Invalid specialist service-account continue runtime payload.',
                        'Invalid specialist isolation context.',
                        'Missing or busy specialist session.',
                        'Specialist process ownership changed.',
                        'Cannot safely replace the previous specialist wrapper. Retry after it exits.',
                        'Unable to confirm isolated specialist relaunch.',
                        'Specialist resume identity mismatch.',
                        'Unable to wake dormant specialist service session',
                        'Unable to wake dormant specialist session',
                    ].includes(decoded.error ?? '');
                    return failedContinuation(decoded?.error || '宿主机续跑失败', !rejected);
                }
                return { ok: true };
            } catch {
                return failedContinuation('宿主机续跑指令超时');
            }
        },
        stopSpecialistSession,
        cleanupChildWorkers, guardChildCompletion,
        revokeSpecialistSessionTokens: async ({ serviceAccountId, sessionId, runId }) => {
            let targetAccountId = serviceAccountId ?? null;
            if (!targetAccountId) {
                const row = await db.session.findUnique({
                    where: { id: sessionId },
                    select: { accountId: true, account: { select: { username: true } } },
                });
                if (row && isSpecialistServiceUsername(row.account?.username)) {
                    targetAccountId = row.accountId;
                }
            }
            if (!targetAccountId) return;
            await lmcAuth.revokeSpecialistSessionTokens(targetAccountId, sessionId, runId);
        },
        accountExists: async (accountId: string) => {
            const row = await db.account.findFirst({ where: withHumanAccountWhere({ id: accountId, enabled: true }), select: { id: true } });
            return Boolean(row);
        },
        onApprovalRequired: async ({ specialist, run, recipientAccountIds }) => {
            sendReceipt(run, specialist);
            await notifySpecialistApprovalRequired(createUnifiedNotifierDeps(), {
                runId: run.id,
                approvalId: run.pendingApproval?.id ?? null,
                specialistName: specialist.name,
                specialistRole: specialist.role,
                inputTitle: run.inputTitle,
                reason: run.pendingApproval?.reason || '等待负责人确认',
                proposedAction: run.pendingApproval?.proposedAction || '',
                recipientAccountIds,
            });
        },
        onApprovalResolved: ({ runId, approvalId, decision, actorId, actorDisplayName }) => {
            void dingtalkApprovalCards.markTargetResolved(
                `specialist:${runId}:${approvalId}`,
                decision === 'approve'
                    ? `已由 ${actorDisplayName} 在网页端批准继续`
                    : `已由 ${actorDisplayName} 在网页端拒绝并中止`,
                actorId,
            ).catch(() => {});
        },
        onRunFinished: async ({ specialist, run, recipientAccountIds, reviewReturned }) => {
            if (run.status !== 'completed' && run.status !== 'failed' && run.status !== 'cancelled') return;
            void cleanupMemberRunWorkspace(run).catch(() => console.warn('[specialists] workspace cleanup failed'));
            sendReceipt(run, specialist);
            let skipPushFor = run.sourceSessionId && hasDmOrigin(run.sourceSessionId)
                ? run.triggeredByAccountId ?? undefined : undefined;
            if (specialist && !reviewReturned && run.status !== 'cancelled' && !run.dingtalkGroupReplyTarget) {
                const send = () => notifyConsoleDm(createUnifiedNotifierDeps(), specialist.ownerAccountId, '数字员工运行提醒',
                    specialist.name + (run.status === 'completed' ? ' 已恢复运行。' : ' 运行失败，请查看运行记录。'));
                if (run.triggerKind === 'schedule') {
                    const notify = await notifyScheduledIncident(createUnifiedNotifierDeps(), scheduledIncident, {
                        specialistId: specialist.id, owner: specialist.ownerAccountId, name: specialist.name, recipients: recipientAccountIds,
                        failure: run.status === 'completed' ? null : run.error || '执行异常',
                    });
                    if (!notify && run.status === 'failed') return;
                } else if (!run.sourceSessionId && allowIncident('specialist:' + specialist.id, run.status === 'completed')) {
                    if (await send().catch(() => false)) skipPushFor = specialist.ownerAccountId;
                }
            }
            await notifySpecialistRunFinished(createUnifiedNotifierDeps(), {
                groupReceipt: !!run.dingtalkGroupReplyTarget,
                skipPushFor,
                incidentHandled: !!specialist && !reviewReturned && run.status !== 'cancelled' && run.triggerKind === 'schedule',
                triggerKind: run.triggerKind,
                sourceSessionId: run.sourceSessionId,
                reviewReturned,
                runId: run.id,
                specialistName: specialist?.name || run.specialistName,
                inputTitle: run.inputTitle,
                status: run.status,
                summary: run.summary,
                error: run.error,
                recipientAccountIds: run.dingtalkGroupReplyTarget && specialist
                    ? [...new Set([...recipientAccountIds, specialist.ownerAccountId])] : recipientAccountIds,
            });
        },
        notifyRealtime: (accountIds: string[]) => notifySpecialistsChanged(accountIds),
        onAudit: async (actorId, action, detail) => {
            try {
                await db.lmcAccessAudit.create({
                    data: {
                        // The audit index requires a string. Keep the nullable speaker in the event itself.
                        actorId: actorId ?? 'dingtalk_group:unbound',
                        targetId: typeof detail?.specialistId === 'string' ? detail.specialistId : 'specialists',
                        kind: 'account',
                        action,
                        after: (actorId === null ? { ...detail, actorId: null } : detail ?? {}) as Prisma.InputJsonValue,
                    },
                });
            } catch { /* best-effort */ }
        },
        log: (message: string) => console.warn(message),
    };
    const { runControl, settleTurn, retryDeferredTurns, scheduler: specialistScheduler, applyDecision: applySpecialistDecision, applyPublishReview } = registerSpecialistRoutes(app, specialistRunner);

    specialistDecisionBridge = applySpecialistDecision;
    publishDecisionBridge = applyPublishReview;
    let reconciling = false;
    const sweepChildren = setInterval(() => {
        if (reconciling) return;
        reconciling = true;
        void reconcileChildSlots().catch(() => console.warn('[specialists] child reconciliation unavailable'))
            .then(retryDeferredTurns)
            .finally(() => { reconciling = false; });
    }, 60_000);
    sweepChildren.unref();
    app.addHook('onClose', async () => clearInterval(sweepChildren));
    onShutdown('lmc-specialists-scheduler', async () => { clearInterval(sweepChildren); specialistScheduler.stop(); });
    app.addHook('onClose', async () => specialistScheduler.stop());
    // Best-effort startup backfill: ensure every existing Digital Specialist has its dedicated non-human service account.
    void (async () => {
        try {
            const existingSpecs = specialistStore.listSpecialists();
            for (const spec of existingSpecs) {
                if (spec.serviceAccountId) continue;
                const svc = await ensureSpecialistServiceAccount(spec);
                specialistStore.setSpecialistServiceAccountId(spec.id, svc.accountId);
            }
        } catch (err) {
            console.warn('[specialists] startup service account backfill skipped:', err instanceof Error ? err.message : String(err));
        }
    })();

    registerSessionCollaborationRoutes(app, {
        authenticate: async (authHeader) => {
            if (!authHeader || !authHeader.startsWith('Bearer ')) return null;
            const token = authHeader.slice(7).trim();
            if (!token) return null;
            const verified = await lmcAuth.verifyToken(token);
            if (!verified) return null;
            const acct = await db.account.findUnique({
                where: { id: verified.userId },
                select: { id: true, role: true, enabled: true },
            });
            if (!acct || !acct.enabled) return null;
            const scope = parseRuntimeScope(verified.extras);
            return {
                accountId: acct.id,
                role: (multiAccountEnabled() ? acct.role : 'admin') as AccountRole,
                kind: verified.kind,
                isConfidentialOrBot: Boolean(scope?.botMode === 'group' || scope?.quickAsk === true || scope?.confidential === true),
            };
        },
        canReadSession: async (accountId, sessionId, authKind) => {
            const row = await readableSession(accountId, sessionId, authKind);
            if (!row) return false;
            return !isConfidentialSessionTag(row.tag);
        },
        listSpecialists: () => specialistStore.listSpecialists(),
        listSpecialistRunsForSession: (sessionId) => specialistStore.listRunsForSourceSession(sessionId),
        listLiaisonRequestsForSession: (sessionId) => teamLiaisonStore.listRequestsForSession(sessionId),
        resolveAccountAvatarUrls: async (accountIds) => {
            const map = new Map<string, string | null>();
            if (accountIds.length === 0) return map;
            const rows = await db.account.findMany({
                where: { id: { in: accountIds } },
                select: { id: true, avatar: true },
            });
            for (const row of rows) {
                const avatarObj = row.avatar && typeof row.avatar === 'object'
                    ? (row.avatar as { path?: unknown; url?: unknown })
                    : null;
                const url = typeof avatarObj?.path === 'string' && avatarObj.path.trim()
                    ? getPublicUrl(avatarObj.path.trim())
                    : (typeof avatarObj?.url === 'string' && avatarObj.url.trim() ? avatarObj.url.trim() : null);
                map.set(row.id, url);
            }
            return map;
        },
        resolveAccountDisplayNames: async (accountIds) => {
            const map = new Map<string, string>();
            if (accountIds.length === 0) return map;
            const rows = await db.account.findMany({
                where: { id: { in: accountIds } },
                select: { id: true, username: true, firstName: true, lastName: true },
            });
            for (const row of rows) {
                const adminNote = memberPolicyStore.getAdminNote(row.id)?.trim() || '';
                const fullName = [row.firstName, row.lastName]
                    .filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
                    .join(' ')
                    .trim();
                map.set(row.id, adminNote || fullName || row.username?.trim() || row.id.slice(0, 8));
            }
            return map;
        },
        listChildWorkers: bindings => db.session.findMany({
            where: { OR: bindings.map(({ accountId, tags }) => ({ accountId, tag: { in: tags } })) },
            select: { id: true, accountId: true, tag: true, active: true, updatedAt: true },
        }),
        resolveReadableSessionIds: async (accountId, authKind, sessionIds) => {
            const set = new Set<string>();
            if (sessionIds.length === 0) return set;
            const rows = await db.session.findMany({
                where: { id: { in: sessionIds } },
                select: { id: true, accountId: true, tag: true, dataEncryptionKey: true, projectId: true },
            });
            const visible = await visibleSessionRows(accountId, authKind, rows, undefined, { includeIdentity: false });
            for (const v of visible) set.add(v.id);
            return set;
        },
    });
    dingtalk.reconcileScheduler();
    dingtalkBot.reconcile();
    receiptQueue.start(async ({ runId, status, approvalId }) => {
        const run = specialistStore.getRun(runId);
        // Never replay obsolete approvals. Rebuild the receipt with today's report and session ACL.
        if (!run || run.status !== status || run.pendingApproval?.id !== approvalId) return true;
        return deliverReceipt(run, specialistStore.getSpecialist(run.specialistId));
    });
    onShutdown('lmc-specialist-receipts', async () => receiptQueue.stop());
    app.addHook('onClose', async () => receiptQueue.stop());
    onShutdown('lmc-dingtalk-bot', async () => dingtalkBot.stop());
    app.addHook('onClose', async () => dingtalkBot.stop());
    // Enabled personal robots start with the server and stop before it goes down.
    if (multiAccountEnabled()) void personalBots.startAll().catch(() => console.log('DingTalk personal robots failed to start'));
    onBeforeShutdown('lmc-dingtalk-personal-bots', async () => personalBots.stopAll());
    app.addHook('onClose', async () => { personalBots.stopAll(); uninstallPersonalBotManager(personalBots); });
    // Generic OIDC / OAuth2 SSO: off unless enabled via admin UI or LMC_OIDC_ENABLED=true.
    let oidcClientCache: { key: string; client: OidcClient } | null = null;
    const oidc = createOidcService({
        repo: prismaOidcRepo,
        runtime: resolveOidcRuntime,
        clientFor: (credentials: OidcCredentials) => {
            const key = digest(JSON.stringify(credentials));
            if (oidcClientCache?.key !== key) {
                oidcClientCache = {
                    key,
                    client: createOidcClient({ credentials, fetch: fetch as unknown as OidcFetchLike }),
                };
            }
            return oidcClientCache.client;
        },
        origin,
        isApprovalPending: (accountId: string) => memberPolicyStore.isApprovalPending(accountId),
        onPendingProvisioned: (accountId: string) => { void notifyAdminsOfPendingMember('oidc', accountId); },
        matchExistingAccount: async ({ dingtalkUserId, dingtalkUnionId }) => {
            if (dingtalkUnionId) {
                const byUnion = await db.lmcDingtalkBinding.findUnique({
                    where: { unionId: dingtalkUnionId },
                    select: { accountId: true, offboardedAt: true },
                });
                if (byUnion) return { kind: 'matched', accountId: byUnion.accountId, blocked: byUnion.offboardedAt !== null };
            }
            if (dingtalkUserId) {
                const dtRuntime = resolveDingtalkRuntime();
                if (dtRuntime.credentials?.corpId) {
                    const byCorpUser = await db.lmcDingtalkBinding.findUnique({
                        where: { corpId_userId: { corpId: dtRuntime.credentials.corpId, userId: dingtalkUserId } },
                        select: { accountId: true, offboardedAt: true },
                    });
                    if (byCorpUser) return { kind: 'matched', accountId: byCorpUser.accountId, blocked: byCorpUser.offboardedAt !== null };
                } else {
                    const rows = await db.lmcDingtalkBinding.findMany({
                        where: { userId: dingtalkUserId },
                        select: { accountId: true, offboardedAt: true },
                        take: 2,
                    });
                    if (rows.length === 1) return { kind: 'matched', accountId: rows[0].accountId, blocked: rows[0].offboardedAt !== null };
                }
            }
            return { kind: 'none' };
        },
        resolveExternalDingtalkBinding: async ({ dingtalkUserId, dingtalkUnionId }) => {
            const dtRuntime = resolveDingtalkRuntime();
            if (!dtRuntime.active || !dtRuntime.credentials) return null;
            if (!dingtalkUserId) return null;
            const key = digest(`${dtRuntime.credentials.appKey}\u0000${dtRuntime.credentials.appSecret}\u0000${dtRuntime.credentials.corpId}`);
            if (dingtalkClient?.key !== key) {
                dingtalkClient = { key, client: createDingtalkClient({ credentials: dtRuntime.credentials, fetch: fetch as unknown as FetchLike }) };
            }
            const status = await dingtalkClient.client.memberStatus(dingtalkUserId, dingtalkUnionId ?? undefined);
            if (status.kind === 'active' && status.unionId) {
                if (dingtalkUnionId && status.unionId !== dingtalkUnionId) return null;
                return { corpId: dtRuntime.credentials.corpId, userId: dingtalkUserId, unionId: status.unionId };
            }
            return null;
        },
        isAccountBlocked: async (accountId: string) => {
            const dt = await db.lmcDingtalkBinding.findUnique({ where: { accountId }, select: { offboardedAt: true } });
            return Boolean(dt?.offboardedAt);
        },
        log: (message: string) => console.log(message),
    });
    registerOidcRoutes(app, {
        origin,
        verifyToken: (token: string) => lmcAuth.verifyToken(token),
        service: oidc,
        multiAccountEnabled,
        config: { view: oidcConfigView, update: updateOidcConfig },
        audit: async (entry) => {
            await db.lmcAccessAudit.create({
                data: {
                    actorId: entry.actorId,
                    targetId: entry.targetId,
                    kind: 'account',
                    action: entry.action,
                    ...(entry.after ? { after: entry.after as Prisma.InputJsonValue } : {}),
                },
            });
        },
        sessionCookie: (token: string) => cookie(token, 30 * 86400),
    });
    const attempts=new Map<string,{count:number,until:number}>();
    // Per (IP, user): the normal lockout. Keyed by both so one client cannot lock a member out from
    // everywhere (single-IP lockout DoS). Per user: a higher global cap that still stops a password
    // guess spread over many addresses.
    const accountAttempts=new Map<string,{count:number,until:number}>();
    const accountGlobalAttempts=new Map<string,{count:number,until:number}>();
    // Device pairing: creating a pending request is limited per IP; polling an existing request with
    // its proof gets a separate, roomier bucket because the CLI polls about once per second.
    const pairingCreateAttempts=new Map<string,{count:number,until:number}>();
    const pairingPollAttempts=new Map<string,{count:number,until:number}>();
    const isolatedAppsOrigin = resolveIsolatedAppsOrigin(origin);
    app.addHook('onRequest',async(req,reply)=>{
        if(isIsolatedAppsHostRequest(req, isolatedAppsOrigin))return;
        if(req.headers.origin&&req.headers.origin!==origin)return reply.code(403).send({error:'请求来源无效'});
    });
    app.addHook('onRequest',async(req,reply)=>{if(req.url.startsWith('/v1/lmc')||req.url.startsWith('/v1/auth'))reply.header('Cache-Control','no-store');});
    app.get('/v1/lmc/setup/status', async () => {
        const status = await getFirstRunSetupStatus(origin);
        const dtOptions = dingtalkLoginOptions(dingtalk, () => resolveDingtalkRuntime().allowPasswordLogin);
        if (!oidc.active()) {
            return dtOptions ? { ...status, loginMethods: dtOptions } : status;
        }
        const dtActive = dingtalk.active();
        const dtAllowPwd = !dtActive || resolveDingtalkRuntime().allowPasswordLogin;
        const oidcAllowPwd = resolveOidcRuntime().allowPasswordLogin;
        return {
            ...status,
            loginMethods: {
                dingtalk: dtActive,
                password: dtAllowPwd && oidcAllowPwd,
                oidc: { enabled: true as const, displayName: oidc.displayName() },
            },
        };
    });
    app.post('/v1/lmc/setup', async (req, reply) => {
        if (req.headers.origin !== origin) return reply.code(403).send({ error: '请求来源无效' });
        if (!checkRateBucket(attempts, req.ip, 10, 15 * 60_000)) {
            return reply.code(429).send({ error: '尝试次数过多，请稍后重试' });
        }

        const status = await getFirstRunSetupStatus(origin);
        if (!status.needsSetup) {
            return reply.code(409).send({ error: '初始化已完成', code: 'setup_already_completed' });
        }
        const rawSetup = z.object({
            username: z.string(),
            password: z.string(),
            setupToken: z.string().max(256).optional(),
        }).safeParse(req.body);
        if (!rawSetup.success) {
            return reply.code(400).send({ error: '请输入用户名和密码', code: 'invalid_setup_input' });
        }
        const setupUsername = rawSetup.data.username.trim();
        if (!/^[\p{L}\p{N}_-]{3,64}$/u.test(setupUsername)) {
            return reply.code(400).send({ error: '用户名需为 3–64 位，仅支持字母、数字、汉字、下划线或连字符', code: 'invalid_username' });
        }
        if (rawSetup.data.password.length < 12) {
            return reply.code(400).send({ error: '密码至少需要 12 位字符，建议混合字母、数字与符号', code: 'password_too_short' });
        }
        if (rawSetup.data.password.length > 256) {
            return reply.code(400).send({ error: '密码长度不能超过 256 位', code: 'password_too_long' });
        }
        const parsed = { data: { username: setupUsername, password: rawSetup.data.password, setupToken: rawSetup.data.setupToken } };
        if (status.tokenRequired && !verifyFirstRunSetupToken(origin, parsed.data.setupToken)) {
            return reply.code(403).send({ error: '初始化令牌无效', code: 'invalid_setup_token' });
        }
        const created = await lmcAuth.createFirstAccount(parsed.data.username, parsed.data.password);
        if (!created) {
            markFirstRunSetupCompleted();
            return reply.code(409).send({ error: '初始化已完成', code: 'setup_already_completed' });
        }
        markFirstRunSetupCompleted();
        attempts.delete(req.ip);
        reply.header('Set-Cookie', cookie(created.token, 30 * 86400));
        return { token: created.token, secret: created.secret };
    });
    app.post('/v1/lmc/login',async(req,reply)=>{
        if(req.headers.origin!==origin)return reply.code(403).send({error:'请求来源无效'});
        if(!checkRateBucket(attempts,req.ip,LOGIN_IP_ATTEMPTS,LOGIN_WINDOW_MS))return reply.code(429).send({error:'尝试次数过多，请稍后重试'});
        const parsed=z.object({username:z.string().min(1).max(64),password:z.string().max(256)}).safeParse(req.body);
        if(!parsed.success)return reply.code(400).send({error:'请输入账号和密码'});
        const normalizedUser=parsed.data.username.trim().toLowerCase();
        if(!checkRateBucket(accountAttempts,`${req.ip}:${normalizedUser}`,LOGIN_ACCOUNT_ATTEMPTS_PER_IP,LOGIN_WINDOW_MS))return reply.code(429).send({error:'该账号登录尝试次数过多，请稍后重试'});
        if(!checkRateBucket(accountGlobalAttempts,normalizedUser,LOGIN_ACCOUNT_ATTEMPTS_GLOBAL,LOGIN_WINDOW_MS))return reply.code(429).send({error:'该账号登录尝试次数过多，请稍后重试'});
        // While both DingTalk and OIDC sign-in are off the original password path runs unchanged.
        let result:{token:string;secret:string}|null;
        if(!dingtalk.active()&&!oidc.active()){
            result=await lmcAuth.login(parsed.data.username,parsed.data.password);
        }else{
            let blockedBy:'dingtalk'|'oidc'|null=null;
            const outcome=await lmcAuth.loginWithGate(parsed.data.username,parsed.data.password,async account=>{
                const role = account.role as AccountRole;
                if(dingtalk.active()&&!(await dingtalk.passwordLoginAllowed({id:account.id,role}))){blockedBy='dingtalk';return false;}
                if(oidc.active()&&!(await oidc.passwordLoginAllowed({id:account.id,role}))){blockedBy='oidc';return false;}
                return true;
            });
            if(!outcome.ok&&outcome.reason==='blocked'){
                if(blockedBy==='oidc')return reply.code(403).send({error:'该账号已绑定统一登录，请使用统一登录',code:'oidc_password_login_disabled'});
                return reply.code(403).send({error:'该账号已绑定钉钉，请使用钉钉登录',code:'password_login_disabled'});
            }
            result=outcome.ok?{token:outcome.token,secret:outcome.secret}:null;
        }
        if(!result)return reply.code(401).send({error:'账号或密码错误'});
        attempts.delete(req.ip);accountAttempts.delete(`${req.ip}:${normalizedUser}`);reply.header('Set-Cookie',cookie(result.token,30*86400));return result;
    });
    app.get('/v1/lmc/session',async(req,reply)=>{
        reply.header('Cache-Control','no-store');
        const credentials=await resolveSessionCookieCredentials(
            req.headers.cookie,
            (token)=>lmcAuth.browserCredentials(token),
        );
        return credentials||reply.code(401).send({error:'请登录'});
    });
    app.post('/v1/lmc/logout',async(req,reply)=>{
        if(req.headers.origin!==origin)return reply.code(403).send({error:'请求来源无效'});
        const tokens = cookieTokens(req);
        let logoutUrl: string | null = null;
        if (oidc.active()) {
            for (const token of tokens) {
                const verified = await lmcAuth.verifyToken(token);
                if (verified && verified.kind === 'web') {
                    logoutUrl = await oidc.buildSessionLogoutUrl(verified.userId, verified.extras);
                    if (logoutUrl) break;
                }
            }
        }
        for(const token of tokens){
            await lmcAuth.invalidateToken(token);
        }
        reply.header('Set-Cookie',cookie('',0));
        return logoutUrl ? {success:true,logoutUrl} : {success:true};
    });
    app.post('/v1/auth',async(_req,reply)=>reply.code(410).send({error:'请使用 LMC 账号登录或在浏览器配对设备'}));
    app.post('/v1/auth/request',async(req,reply)=>{
        const parsed=requestSchema.safeParse(req.body);if(!parsed.success)return reply.code(400).send({error:'Invalid pairing request'});
        const {publicKey,pollSecret,supportsV2}=parsed.data,hex=Buffer.from(publicKey,'base64').toString('hex');
        const existing=await db.terminalAuthRequest.findUnique({where:{publicKey:hex}});
        if(!checkRateBucket(existing?pairingPollAttempts:pairingCreateAttempts,req.ip,existing?PAIRING_POLLS_PER_IP:PAIRING_REQUESTS_PER_IP,PAIRING_RATE_WINDOW_MS))return reply.code(429).send({error:'Too many pairing requests'});
        if(existing&&(existing.consumedAt||expired(existing.createdAt)))return reply.code(410).send({error:'配对已失效，请重新发起'});
        // Bound unapproved requests without an unbounded public registration table.
        if(!existing){
            await db.terminalAuthRequest.deleteMany({where:{createdAt:{lt:new Date(Date.now()-10*60_000)}}});
            if(await db.terminalAuthRequest.count()>=1000)return reply.code(429).send({error:'Too many pending requests'});
        }
        const record=await db.terminalAuthRequest.upsert({where:{publicKey:hex},update:{},create:{publicKey:hex,pollHash:digest(pollSecret),supportsV2:supportsV2??false}});
        if(!record.pollHash||!safeHexEqual(record.pollHash,digest(pollSecret)))return reply.code(401).send({error:'Pairing proof invalid'});
        if(!record.response||!record.responseAccountId)return {state:'requested'};
        const claimed=await db.terminalAuthRequest.updateMany({where:{id:record.id,consumedAt:null},data:{consumedAt:new Date()}});
        if(!claimed.count)return reply.code(410).send({error:'配对已完成'});
        return {state:'authorized',response:record.response,token:await lmcAuth.createToken(record.responseAccountId,{pairing:record.id})};
    });
    app.get('/v1/auth/request/status',async(req,reply)=>{
        const user=await lmcAuth.verifyToken(bearer(req));if(!user||user.kind!=='web')return reply.code(401).send({error:'请登录'});
        const parsed=z.object({publicKey:keySchema}).safeParse(req.query);if(!parsed.success)return reply.code(400).send({error:'Invalid public key'});
        const record=await db.terminalAuthRequest.findUnique({where:{publicKey:Buffer.from(parsed.data.publicKey,'base64').toString('hex')}});
        if(!record||expired(record.createdAt)||record.consumedAt)return {status:'not_found',supportsV2:false};
        return {status:record.response?'authorized':'pending',supportsV2:record.supportsV2};
    });
    app.post('/v1/auth/response',async(req,reply)=>{
        const user=await lmcAuth.verifyToken(bearer(req));if(!user||user.kind!=='web')return reply.code(401).send({error:'请登录'});
        const parsed=z.object({publicKey:keySchema,response:z.string().min(1).max(8192)}).safeParse(req.body);if(!parsed.success)return reply.code(400).send({error:'Invalid response'});
        const changed=await db.terminalAuthRequest.updateMany({where:{publicKey:Buffer.from(parsed.data.publicKey,'base64').toString('hex'),createdAt:{gt:new Date(Date.now()-10*60_000)},response:null,consumedAt:null},data:{response:parsed.data.response,responseAccountId:user.userId}});
        return changed.count?{success:true}:reply.code(409).send({error:'配对已失效或已被处理'});
    });
    app.post('/v1/lmc/device/logout',async(req,reply)=>{
        const token=bearer(req), user=await lmcAuth.verifyToken(token);
        if(!user||user.kind!=='device')return reply.code(401).send({error:'设备授权已失效'});
        await lmcAuth.invalidateToken(token);return {success:true};
    });
    app.get('/v1/lmc/devices',async(req,reply)=>{
        const user=await lmcAuth.verifyToken(bearer(req));if(!user||user.kind!=='web')return reply.code(401).send({error:'请登录'});
        const devices=await db.lmcLogin.findMany({where:{accountId:user.userId,kind:'device'},select:{hash:true,createdAt:true,expiresAt:true,extras:true}});
        return {devices:devices.map(({hash,...rest})=>({id:hash,...rest}))};
    });
    app.delete('/v1/lmc/devices/:id',async(req,reply)=>{
        const user=await lmcAuth.verifyToken(bearer(req));if(!user||user.kind!=='web')return reply.code(401).send({error:'请登录'});
        const {id}=req.params as {id:string};
        const result=await db.lmcLogin.deleteMany({where:{hash:id,accountId:user.userId,kind:'device'}});
        if(!result.count)return reply.code(404).send({error:'设备不存在'});
        authRevocations.emit('hash',id);return {success:true};
    });
}
