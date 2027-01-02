import { extendRunBundle, allowsGroupBusinessRead } from './runAccess';
import { groupRunPrincipal, manualCaller, type GroupPrincipal } from '../specialists/inheritance';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { AccessError, canManageTeamCapabilities, type AccountRole } from '../access/policy';
import { honorStore } from '../honors/store';
import { parseRuntimeScope, type RuntimeScope } from '../access/runtimeScope';
import { isGroupPublicSpecialist } from '../specialists/groupAccess';
import { specialistStore } from '../specialists/store';
import { readSessionCookies } from '../sessionCookies';
import { communityItemIdFor } from './communityShare';
import {
    assertMarketplaceCommentLikeRateLimit,
    assertMarketplaceCommentRateLimit,
    marketplaceCommentStore,
    toMarketplaceCommentView,
} from './comments';
import { marketplaceStore } from './store';
import type { MarketplaceRuntimeIdentity } from './identityToken';
import {
    discoverMcpOAuthMetadata,
    exchangeOAuthAuthorizationCode,
    LOOPBACK_OAUTH_REDIRECT_URI,
    marketplaceOAuthTransactions,
    parseManualOAuthCallbackUrl,
    registerOAuthClient,
    renderOAuthCallbackHtml,
    renderOAuthHandoffConfirmHtml,
    type OAuthDeliveryMode,
    type OAuthHttpDeps,
    type OAuthTokenEndpointAuthMethod,
} from './oauth';
import { probeMarketplaceMcpItem } from './probe';
import { isGroupReadTool } from './groupReadTools';
import { readGroupToolList } from './groupToolList';
import { inspectMcpRelayPostBody } from './relayPolicy';
import { mcpRelayAuditStore } from './relayAudit';
import {
    buildCustomizedFigmaPluginZip,
    derivePersonalBridgeChannel,
    isValidFigmaBridgeChannel,
    resolveBridgeInternalUrl,
    signFigmaBridgePluginToken,
} from './figmaBridge';
import { PinnedHttpError, pinnedHttpStreamRequest } from '../resourceHub/tlsPin';
import {
    buildPromptSuggestions,
    optimizePrompt,
    PromptOptimizeInputSchema,
} from './promptHelper';
import {
    ComposerPredictInputSchema,
    predictComposerNextMessage,
} from './composerPredict';
import {
    AdminAudiencePatchSchema,
    AdminPolicyPatchSchema,
    AiPersonalizationPatchSchema,
    CapabilityRollbackInputSchema,
    CommunityLikeInputSchema,
    CommunityPromoteToTeamInputSchema,
    CommunityReviewInputSchema,
    CommunityShareInputSchema,
    CustomItemInputSchema,
    CustomItemPatchSchema,
    ItemInvokeInputSchema,
    LocalInventoryReportSchema,
    ManagedItemOverridePatchSchema,
    ManagedSecretUpsertSchema,
    type MarketplaceActiveSpecialistDigestItem,
    MarketplaceCommentCreateInputSchema,
    MarketplaceCommentLikeInputSchema,
    type MarketplaceCommentTag,
    McpOAuthCompleteInputSchema,
    McpOAuthStartInputSchema,
    McpRelayPolicySchema,
    SAFE_ACCOUNT_ID_RE,
    SAFE_COMMENT_ID_RE,
    SAFE_ITEM_ID_RE,
    SAFE_SECRET_KEY_RE,
    SAFE_SLUG_RE,
    SubscriptionPatchSchema,
    WorkflowRenderInputSchema,
    type AccountAudienceContext,
} from './types';

export interface MarketplaceMemberSummary {
    id: string;
    username: string | null;
    role: AccountRole;
    enabled: boolean;
    createdAt: number;
}

export interface MarketplaceAudienceDepartmentOption {
    corpId: string;
    deptId: string;
    name: string;
    parentId: string | null;
    memberCount: number;
}

export interface MarketplaceAudienceMemberOption {
    id: string;
    username: string | null;
    displayName: string;
    role: AccountRole;
    enabled: boolean;
    deptIds: string[];
    deptPath: string | null;
    topDeptName: string | null;
}

export interface MarketplaceRouteDeps {
    memoryRuntime?: typeof import('../memory/runtime').memoryRuntime;
    memoryRevision?: typeof import('../memory/runtime').memoryRevision;
    relayMemory?: typeof import('../memory/operations').relayMemory;
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    loadAccountRole: (userId: string) => Promise<{ id: string; role: AccountRole; enabled: boolean } | null>;
    loadAccountIdentity?: (userId: string) => Promise<MarketplaceRuntimeIdentity | null>;
    /** Directory + override department IDs (including ancestors) used for audience matching. */
    loadAccountAudienceContext?: (userId: string) => Promise<AccountAudienceContext | null>;
    /** Department tree + members with their department ancestor chains for the admin audience picker. */
    listAudienceOptions?: () => Promise<{
        departments: MarketplaceAudienceDepartmentOption[];
        members: MarketplaceAudienceMemberOption[];
    }>;
    listTeamAccounts?: () => Promise<MarketplaceMemberSummary[]>;
    /** Display name and top-level department shown next to an item the account shares with the team. */
    loadAuthorProfile?: (userId: string) => Promise<{ name: string; department?: string } | null>;
    resolveGroupTopDeptId?: (sessionId: string) => string | undefined;
    listGroupActiveSpecialists?: () => readonly MarketplaceActiveSpecialistDigestItem[];
    resolveGroupPrincipal?: (sessionId: string, hostId: string) => (GroupPrincipal & { personalOwnerAccountId?: string }) | null;
    isCurrentGroupSpeaker?: (identity: MarketplaceRuntimeIdentity, staffId?: string, personalOwnerAccountId?: string) => boolean;
    allowGroupBusiness?: (conversationId: string, personalOwnerAccountId?: string) => boolean;
    allowMemberInheritance?: (accountId: string) => boolean;
    resolveMemberProject?: (accountId: string, sessionId: string, machineId: string) =>
        Promise<{ accountId: string; username?: string; project: string } | null>;
    resolveSpecialistMemory?: (accountId: string, scope: RuntimeScope) =>
        Promise<import('../specialists/memoryPolicy').SpecialistMemoryGrant>;
    /** Resolves configured allowed Marketplace item IDs for a dedicated Digital Specialist service session. */
    resolveSpecialistAllowedItemIds?: (specialistId?: string, runId?: string) => readonly string[] | null;
    /**
     * Resolves the delegated human account ID whose directory identity may be signed into
     * `${yulor:identityToken}` for allowlisted team MCPs during an active Digital Specialist run
     * (dispatching member for manual runs; specialist owner for autonomous schedule/webhook runs).
     */
    resolveSpecialistIdentityAccountId?: (specialistId?: string, runId?: string) => string | null;
    /** Lists enabled, manually dispatchable Digital Specialists visible to a human member for Turn-1 proactive delegation. */
    listActiveSpecialistsDigest?: (
        accountId: string,
        role: AccountRole,
        audienceCtx: AccountAudienceContext | null,
    ) => readonly MarketplaceActiveSpecialistDigestItem[];
    onAdminMutation?: (input: {
        actorId: string;
        targetAccountId?: string;
        action: string;
        detail?: Record<string, unknown>;
    }) => Promise<void> | void;
    /** Optional notification hook when a shared capability transitions into `pending_review`. */
    onCommunityPendingReview?: (input: {
        sharedItemId: string;
        itemName: string;
        kind: string;
        authorAccountId: string;
        authorName?: string | null;
        authorDepartment?: string | null;
        isResubmission?: boolean;
    }) => Promise<void> | void;
    /** Optional notification hook when a manager reviews or promotes a shared capability. */
    onCommunityReviewed?: (input: {
        actorAccountId: string;
        authorAccountId: string;
        itemId?: string | null;
        itemName: string;
        kind?: string;
        action: 'approve' | 'reject' | 'takedown' | 'restore' | 'promote' | 'promote_to_team';
        reason?: string | null;
    }) => Promise<void> | void;
    /** Optional notification hook when a teammate comments on or replies inside a capability thread. */
    onCommentCreated?: (input: {
        actorAccountId: string;
        actorName?: string | null;
        actorDepartment?: string | null;
        authorAccountId?: string | null;
        replyToAuthorAccountId?: string | null;
        itemId?: string | null;
        itemName: string;
        kind?: string;
        tag?: MarketplaceCommentTag | null;
        body: string;
    }) => Promise<void> | void;
    /** Optional HTTP/DNS dependency injection for remote MCP OAuth 2.0 tests. */
    oauthHttpDeps?: OAuthHttpDeps;
    /**
     * Resolves canonical RFC1918 IPv4 addresses of the actor's own SSH-verified bound personal PCs
     * (excluding server NICs and registered Yulor Agent/cluster hosts) for personal custom HTTP/SSE MCPs.
     */
    resolveAllowedPersonalPrivateIps?: (accountId: string) => Promise<string[]>;
}

const itemParamsSchema = z.object({ id: z.string().regex(SAFE_ITEM_ID_RE) }).strict();
const itemCommentParamsSchema = z.object({
    id: z.string().regex(SAFE_ITEM_ID_RE),
    commentId: z.string().regex(SAFE_COMMENT_ID_RE),
}).strict();
const memberParamsSchema = z.object({ id: z.string().regex(SAFE_ACCOUNT_ID_RE) }).strict();
const memberItemParamsSchema = z.object({
    id: z.string().regex(SAFE_ACCOUNT_ID_RE),
    itemId: z.string().regex(SAFE_ITEM_ID_RE),
}).strict();
const memberSecretParamsSchema = z.object({
    id: z.string().regex(SAFE_ACCOUNT_ID_RE),
    key: z.string().regex(SAFE_SECRET_KEY_RE),
}).strict();

const PROBE_RATE_WINDOW_MS = 60_000;
const PROBE_RATE_MAX_REQUESTS = 20;
const probeRateBuckets = new Map<string, number[]>();

const COMPOSER_PREDICT_RATE_WINDOW_MS = 60_000;
const COMPOSER_PREDICT_RATE_MAX_REQUESTS = 24;
const composerPredictRateBuckets = new Map<string, number[]>();

function consumeComposerPredictRateLimit(accountId: string, now = Date.now()): boolean {
    const cutoff = now - COMPOSER_PREDICT_RATE_WINDOW_MS;
    const prev = composerPredictRateBuckets.get(accountId);
    const active = prev ? prev.filter((ts) => ts > cutoff) : [];
    if (active.length >= COMPOSER_PREDICT_RATE_MAX_REQUESTS) {
        composerPredictRateBuckets.set(accountId, active);
        return false;
    }
    active.push(now);
    composerPredictRateBuckets.set(accountId, active);
    if (composerPredictRateBuckets.size > 512) {
        for (const [key, entries] of composerPredictRateBuckets) {
            if (entries.every((ts) => ts <= cutoff)) {
                composerPredictRateBuckets.delete(key);
            }
        }
    }
    return true;
}

export function resetComposerPredictRateLimitForTests(): void {
    composerPredictRateBuckets.clear();
}

function assertProbeRateLimit(accountId: string, now = Date.now()): void {
    const cutoff = now - PROBE_RATE_WINDOW_MS;
    const prev = probeRateBuckets.get(accountId);
    const active = prev ? prev.filter((ts) => ts > cutoff) : [];
    if (active.length >= PROBE_RATE_MAX_REQUESTS) {
        probeRateBuckets.set(accountId, active);
        throw new AccessError(429, 'rate_limited', '检测过于频繁，请稍后再试');
    }
    active.push(now);
    probeRateBuckets.set(accountId, active);
    if (probeRateBuckets.size > 512) {
        for (const [key, entries] of probeRateBuckets) {
            if (entries.every((ts) => ts <= cutoff)) {
                probeRateBuckets.delete(key);
            }
        }
    }
}

export function formatMarketplaceValidationError(error: z.ZodError): {
    message: string;
    issues: Array<{ path: string; code: string; message: string }>;
} {
    const issues = error.issues.slice(0, 6).map((issue) => {
        const path = issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)';
        let msg = issue.message;
        if (issue.code === 'unrecognized_keys' && Array.isArray((issue as { keys?: unknown }).keys)) {
            const keys = ((issue as { keys: string[] }).keys).slice(0, 5).join(', ');
            msg = `包含未支持的字段: ${keys}`;
        }
        return {
            path,
            code: issue.code,
            message: msg.slice(0, 160),
        };
    });
    const summary = issues
        .slice(0, 3)
        .map((it) => (it.path === '(root)' ? it.message : `${it.path}: ${it.message}`))
        .join('; ');
    const message = summary ? `输入参数格式无效 (${summary})`.slice(0, 420) : '输入参数格式无效';
    return { message, issues };
}

function parse<T>(schema: z.ZodType<T>, value: unknown): T {
    const res = schema.safeParse(value);
    if (!res.success) {
        const formatted = formatMarketplaceValidationError(res.error);
        throw new AccessError(400, 'invalid_input', formatted.message, { issues: formatted.issues });
    }
    return res.data;
}

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : '';
}

const OAUTH_BIND_COOKIE_NAME = 'lmc_mcp_oauth_bind';
const OAUTH_BIND_COOKIE_RE = /^[A-Za-z0-9_-]{32,128}$/;

function readNamedCookie(cookieHeader: unknown, name: string): string | null {
    if (typeof cookieHeader !== 'string' || !cookieHeader) return null;
    const prefix = `${name}=`;
    for (const part of cookieHeader.split(';')) {
        const trimmed = part.trim();
        if (!trimmed.startsWith(prefix)) continue;
        const val = trimmed.slice(prefix.length).trim();
        if (OAUTH_BIND_COOKIE_RE.test(val)) return val;
    }
    return null;
}

function hashOAuthBindToken(token: string): string {
    return createHash('sha256').update(token, 'utf8').digest('hex');
}

function verifyOAuthBindHash(cookieToken: string | null, expectedHash: string): boolean {
    if (!cookieToken) return false;
    const actual = Buffer.from(hashOAuthBindToken(cookieToken), 'utf8');
    const expected = Buffer.from(expectedHash, 'utf8');
    return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function registerMarketplaceRoutes(app: FastifyInstance, deps: MarketplaceRouteDeps): void {
    app.register(async (scope) => {
        scope.removeContentTypeParser('application/json');
        scope.addContentTypeParser('application/json', { parseAs: 'string' }, (_req, body, done) => {
            const text = typeof body === 'string' ? body.trim() : '';
            if (!text) return done(null, undefined);
            try { done(null, JSON.parse(text)); }
            catch { done(new AccessError(400, 'invalid_input', '请求体不是合法的 JSON 格式')); }
        });

        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            const pathname = req.url.split('?')[0];
            const isOAuthBrowserFlow = req.method === 'GET'
                && (pathname === '/v1/lmc/marketplace/oauth/callback' || pathname === '/v1/lmc/marketplace/oauth/handoff');
            if (!isOAuthBrowserFlow && req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'invalid_origin' });
            }
        });

        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({
                    error: error.message,
                    code: error.code,
                    ...(error.details ?? {}),
                });
            }
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '能力市场操作失败，请稍后重试', code: 'marketplace_error' });
        });

        const requireAuth = async (req: FastifyRequest, allowedKinds: readonly string[]) => {
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified) throw new AccessError(401, 'auth_required', '请先登录 Yulor');
            if (!allowedKinds.includes(verified.kind)) {
                throw new AccessError(
                    403,
                    verified.kind === 'web' ? 'runtime_token_required' : 'web_required',
                    verified.kind === 'web'
                        ? '运行时密钥解析接口仅允许受信任 Agent 运行时调用'
                        : '此管理操作仅允许通过 Yulor 网页端或管理员设备凭据执行',
                );
            }
            const account = await deps.loadAccountRole(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            return { ...account, tokenKind: verified.kind, tokenExtras: verified.extras };
        };
        /** True for the credential of a session that answers in a company group chat. */
        const isGroupBotSession = (actor: { tokenKind: string; tokenExtras?: unknown }): boolean =>
            actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group';
        /** True for the credential of a Reading Room Quick Ask session (lightweight isolated runtime). */
        const isQuickAskSession = (actor: { tokenKind: string; tokenExtras?: unknown }): boolean =>
            actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.quickAsk === true;
        /** True for the credential of an executive confidential session (read-only memory + local cleanup). */
        const isConfidentialSession = (actor: { tokenKind: string; tokenExtras?: unknown }): boolean =>
            actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.confidential === true;
        const specialistServiceScope = (actor: { tokenKind: string; tokenExtras?: unknown }) => {
            if (actor.tokenKind !== 'session') return null;
            const parsed = parseRuntimeScope(actor.tokenExtras);
            return parsed?.specialistService === true ? parsed : null;
        };

        /**
         * Marketplace governance accepts browser ('web') credentials for both 'admin' and
         * 'co_admin', and host-owner Agent ('device') credentials strictly for full 'admin'
         * accounts (supporting trusted admin_manage_marketplace / admin_manage_members MCP tools).
         * Co-admin device tokens, shared-device 'session' tokens, and regular 'member' accounts
         * are strictly rejected.
         */
        const requireMarketplaceManager = async (req: FastifyRequest) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (!canManageTeamCapabilities(actor.role)) {
                throw new AccessError(403, 'admin_required', '需要管理员或协管员权限');
            }
            if (actor.tokenKind === 'device' && actor.role !== 'admin') {
                throw new AccessError(403, 'web_required', '协管员管理操作仅允许通过 Yulor 网页端执行');
            }
            return actor;
        };

        /**
         * High-sensitivity moderation and destructive bulk-wipe actions strictly require a
         * browser-authenticated ('web') admin/co-admin session (never a permanent 'device' token).
         */
        const requireMarketplaceWebManager = async (req: FastifyRequest) => {
            const actor = await requireAuth(req, ['web']);
            if (!canManageTeamCapabilities(actor.role)) {
                throw new AccessError(403, 'admin_required', '需要管理员或协管员权限');
            }
            return actor;
        };

        /**
         * Elevating a member-shared community item into an official Team catalog item
         * (which grants `urlFromAdmin` intranet reach and full team policy governance)
         * is strictly limited to full administrators on a browser ('web') session.
         */
        const requireMarketplaceWebAdmin = async (req: FastifyRequest) => {
            const actor = await requireAuth(req, ['web']);
            if (actor.role !== 'admin') {
                throw new AccessError(403, 'admin_required', '将共享能力转为团队能力仅限管理员操作');
            }
            return actor;
        };

        /**
         * Co-admins may configure regular members and other co-admins, but may never
         * modify full administrator accounts or grant host-level admin-grant capabilities
         * (such as host desktop control) to prevent indirect session/host escalation.
         */
        const assertCanManageTargetMember = (
            actor: { role: AccountRole },
            target: { role: AccountRole },
            itemId?: string,
        ) => {
            if (actor.role !== 'admin') {
                if (target.role === 'admin') {
                    throw new AccessError(403, 'admin_required', '协管员不可修改管理员账号的托管能力或凭据');
                }
                if (itemId && marketplaceStore.requiresFullAdminGrant(itemId)) {
                    throw new AccessError(403, 'admin_required', '该受限团队能力仅限管理员授权或修改');
                }
            }
        };

        const loadAudienceCtx = async (userId: string): Promise<AccountAudienceContext | null> => {
            if (!deps.loadAccountAudienceContext) return null;
            try {
                return await deps.loadAccountAudienceContext(userId);
            } catch {
                return null;
            }
        };

        const loadActorName = async (userId: string): Promise<string | undefined> => {
            if (!deps.loadAuthorProfile) return undefined;
            try {
                const profile = await deps.loadAuthorProfile(userId);
                return profile?.name?.trim() || undefined;
            } catch {
                return undefined;
            }
        };

        // ── Member & Admin Sanitized Marketplace APIs (Zero plaintext secrets) ──

        scope.get('/v1/lmc/marketplace', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const audienceCtx = await loadAudienceCtx(actor.id);
            return marketplaceStore.getView(actor.id, actor.role, audienceCtx);
        });

        const loadRuntimeIdentity = async (
            actorId: string,
            specScope: { specialistId?: string; specialistRunId?: string; specialistChildWorker?: true } | null,
            groupSafeOnly: boolean,
        ): Promise<MarketplaceRuntimeIdentity | null> => {
            if (groupSafeOnly || specScope?.specialistChildWorker || !deps.loadAccountIdentity) return null;
            const targetAccountId = specScope
                ? (deps.resolveSpecialistIdentityAccountId?.(specScope.specialistId, specScope.specialistRunId) ?? null)
                : actorId;
            if (!targetAccountId) return null;
            let loaded: MarketplaceRuntimeIdentity | null;
            try {
                loaded = await deps.loadAccountIdentity(targetAccountId);
            } catch {
                return null;
            }
            if (!loaded) return null;
            if (specScope) {
                // Re-verify active run & delegated account AFTER the async DB read so a run that
                // terminated mid-lookup can never mint a fresh identity assertion, and clamp role
                // strictly to `member` so admin dispatchers/owners never grant admin claims downstream.
                const rechecked = deps.resolveSpecialistIdentityAccountId?.(specScope.specialistId, specScope.specialistRunId) ?? null;
                if (!rechecked || rechecked !== targetAccountId) return null;
                return { ...loaded, role: 'member' };
            }
            return loaded;
        };

        const groupPrincipal = (actor: { id: string; tokenKind: string; tokenExtras?: unknown }) => {
            const scope = actor.tokenKind === 'session' ? parseRuntimeScope(actor.tokenExtras) : null;
            if (!scope || scope.quickAsk || scope.confidential || scope.botMode === 'dm') return null;
            const direct = scope.botMode === 'group' && !scope.specialistService;
            const directPrincipal = direct ? deps.resolveGroupPrincipal?.(scope.sessionId, actor.id) : null;
            const principal = direct ? directPrincipal : groupRunPrincipal(actor.id, scope);
            if (!principal) return null;
            const personalOwnerAccountId = direct ? directPrincipal?.personalOwnerAccountId
                : specialistStore.getRun(scope.specialistRunId!)?.dingtalkGroupReplyTarget?.personalOwnerAccountId;
            if (personalOwnerAccountId && (personalOwnerAccountId !== principal.hostId || personalOwnerAccountId !== principal.speakerId)) return null;
            return deps.allowGroupBusiness?.(principal.conversationId, personalOwnerAccountId)
                ? { ...principal, personalOwnerAccountId } : null;
        };

        const isGroupRun = (scope: RuntimeScope | null) => !!(scope?.specialistRunId
            && specialistStore.getRun(scope.specialistRunId)?.dingtalkGroupReplyTarget);

        const groupServers = (actor: { id: string; tokenKind: string; tokenExtras?: unknown }, spec: RuntimeScope | null) => {
            if (isGroupBotSession(actor)) return deps.resolveGroupPrincipal ? marketplaceStore.groupBusinessServers() : [];
            if (isGroupRun(spec)) return groupPrincipal(actor) ? marketplaceStore.groupBusinessServers() : [];
            return undefined;
        };
        const reservedGroupServers = (spec: RuntimeScope | null) =>
            isGroupRun(spec) ? marketplaceStore.groupBusinessServers() : undefined;

        const eligibleCaller = (accountId: string, spec: RuntimeScope | null, identity: MarketplaceRuntimeIdentity | null) => {
            if (!identity || identity.dingtalkOffboarded || identity.username?.startsWith('__specialist__')
                || !deps.allowMemberInheritance?.(identity.accountId)) return null;
            return manualCaller(accountId, spec) === identity.accountId ? identity.accountId : null;
        };

        const loadBundleAccess = async (actorId: string, specScope: RuntimeScope | null, groupSafeOnly: boolean, refresh = false) => {
            const identity = await loadRuntimeIdentity(actorId, specScope, groupSafeOnly);
            if (!specScope) return { identity };
            const { specialistId, specialistRunId } = specScope;
            const specialistAllowedItemIds = deps.resolveSpecialistAllowedItemIds?.(specialistId, specialistRunId) ?? [];
            // Service accounts have no personal switch. For an exclusive role the
            // native grant follows its owner's setting, including automated runs.
            const spec = specScope.specialistId ? specialistStore.getSpecialist(specScope.specialistId) : null;
            let specialistMemoryEnabled = !specialistAllowedItemIds.length || specialistAllowedItemIds.includes('nowledge-mem');
            if (specialistMemoryEnabled && spec?.memoryScope === 'personal_only' && !isGroupRun(specScope)) {
                const owner = await deps.loadAccountRole(spec.ownerAccountId);
                specialistMemoryEnabled = !!owner?.enabled && marketplaceStore.memoryEnabled(owner.id, owner.role, false,
                    await loadAudienceCtx(owner.id));
            }
            const callerId = eligibleCaller(actorId, specScope, identity);
            const audienceContext = callerId ? await loadAudienceCtx(callerId) : null;
            if (callerId && identity && refresh && eligibleCaller(actorId, specScope, identity)) {
                await marketplaceStore.ensureAccountMcpOAuthFresh(callerId, 'member', {
                    identity, audienceCtx: audienceContext, httpDeps: { ...deps.oauthHttpDeps, tokenTimeoutMs: 3500 },
                }).catch(() => undefined);
            }
            const member = callerId && eligibleCaller(actorId, specScope, identity)
                ? marketplaceStore.resolveRuntimeBundle(callerId, 'member', identity, { audienceContext, skipCommunityUsage: true })
                : undefined;
            const memberMemory = member?.builtinRequiredMcps.includes('nowledge-mem');
            const memoryAllowed = memberMemory || !specialistAllowedItemIds.length || specialistAllowedItemIds.includes('nowledge-mem');
            const specialistMemory: import('../specialists/memoryPolicy').SpecialistMemoryGrant = memoryAllowed && deps.resolveSpecialistMemory
                ? await deps.resolveSpecialistMemory(actorId, specScope).catch(() => ({})) : {};
            // A terminal transition during memory resolution also invalidates earlier directory claims.
            const source = member && specialistRunId ? specialistStore.getRun(specialistRunId)?.sourceSessionId : null;
            const project = refresh && source && callerId && deps.resolveMemberProject
                ? await deps.resolveMemberProject(callerId, source, specScope.machineId).catch(() => null) : null;
            const stillDelegated = identity && identity.accountId === deps.resolveSpecialistIdentityAccountId?.(specialistId, specialistRunId);
            const current = stillDelegated && eligibleCaller(actorId, specScope, identity) ? member : undefined;
            if (!current || !memberMemory) {
                delete specialistMemory.specialistCallerReadOnlySpaceId;
                delete specialistMemory.specialistCallerDeptSpaceId;
            }
            const allowed = current && memberMemory && specialistAllowedItemIds.length
                ? [...new Set([...specialistAllowedItemIds, 'nowledge-mem'])] : specialistAllowedItemIds;
            return { identity: stillDelegated ? identity : null, specialistAllowedItemIds: allowed, specialistMemoryEnabled,
                specialistMemory: callerId && (!current || !memberMemory) ? {} : specialistMemory, member: current,
                source: current ? source : null, project: current ? project : null };
        };

        // Never reuse the host account's audience-filtered digest, even if it is an administrator.
        const groupTopDept = (actor: { tokenExtras?: unknown }) => {
            const scope = parseRuntimeScope(actor.tokenExtras);
            return scope?.botMode === 'group' && !scope.confidential && !scope.specialistService && !scope.quickAsk
                ? deps.resolveGroupTopDeptId?.(scope.sessionId) : undefined;
        };
        const groupSpecialists = () => deps.listGroupActiveSpecialists?.() ?? specialistStore.listSpecialists()
            .filter(s => isGroupPublicSpecialist(s) && s.triggers.manualEnabled)
            .map(({ id, name, role, duty }) => ({ id, name, role, duty }));

        scope.get('/v1/lmc/marketplace/revisions', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const groupSafeOnly = isGroupBotSession(actor);
            const quickAskOnly = !groupSafeOnly && isQuickAskSession(actor);
            const confidentialOnly = !groupSafeOnly && isConfidentialSession(actor);
            const specScope = (!groupSafeOnly && !quickAskOnly) ? specialistServiceScope(actor) : null;
            const specialistServiceOnly = Boolean(specScope);
            const { identity, specialistAllowedItemIds, specialistMemory, specialistMemoryEnabled, member, source } =
                await loadBundleAccess(actor.id, specScope, groupSafeOnly, false);
            const business = groupServers(actor, specScope);
            const audienceCtx = (groupSafeOnly || specialistServiceOnly) ? null : await loadAudienceCtx(actor.id);
            const allowedPersonalPrivateIps = !(groupSafeOnly || quickAskOnly || confidentialOnly || specialistServiceOnly) && deps.resolveAllowedPersonalPrivateIps
                ? await deps.resolveAllowedPersonalPrivateIps(actor.id).catch(() => [])
                : undefined;
            const activeSpecialists = !(groupSafeOnly || quickAskOnly || confidentialOnly || specialistServiceOnly) && deps.listActiveSpecialistsDigest
                ? deps.listActiveSpecialistsDigest(actor.id, actor.role, audienceCtx)
                : undefined;
            const options = {
                ...(groupSafeOnly ? { groupSafeOnly: true, groupSafeTopDeptId: groupTopDept(actor), groupActiveSpecialists: groupSpecialists() } : {}),
                ...(quickAskOnly ? { quickAskOnly: true } : {}),
                ...(confidentialOnly ? { confidentialOnly: true } : {}),
                ...(specialistServiceOnly ? { specialistServiceOnly: true, specialistAllowedItemIds, specialistMemory, specialistMemoryEnabled } : {}),
                ...(audienceCtx ? { audienceContext: audienceCtx } : {}),
                ...(allowedPersonalPrivateIps && allowedPersonalPrivateIps.length > 0 ? { allowedPersonalPrivateIps } : {}),
                ...(activeSpecialists && activeSpecialists.length > 0 ? { activeSpecialists } : {}),
            } as const;
            if (!specialistServiceOnly && !groupSafeOnly) {
                const values = marketplaceStore.getRevisions(actor.id, actor.role, identity, options);
                return deps.memoryRevision ? deps.memoryRevision(values) : values;
            }
            const base = marketplaceStore.resolveRuntimeBundle(actor.id, actor.role, identity, { ...options, skipCommunityUsage: true });
            const { revision, hotRevision, mcpRevision } = extendRunBundle(base, member, business, source, reservedGroupServers(specScope));
            const values = { revision, hotRevision, mcpRevision };
            return deps.memoryRevision ? deps.memoryRevision(values) : values;
        });

        scope.get('/v1/lmc/marketplace/personalization', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const audienceCtx = await loadAudienceCtx(actor.id);
            return marketplaceStore.getPersonalization(actor.id, actor.role, audienceCtx);
        });

        scope.put('/v1/lmc/marketplace/personalization', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const patch = parse(AiPersonalizationPatchSchema, req.body ?? {});
            const audienceCtx = await loadAudienceCtx(actor.id);
            return marketplaceStore.updatePersonalization(actor.id, actor.role, patch, audienceCtx);
        });

        scope.put('/v1/lmc/marketplace/items/:id/subscription', { bodyLimit: 64 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const { id } = parse(itemParamsSchema, req.params);
            const patch = parse(SubscriptionPatchSchema, req.body ?? {});
            const audienceCtx = await loadAudienceCtx(actor.id);
            const item = marketplaceStore.updateSubscription(actor.id, actor.role, id, patch, audienceCtx);
            return { item };
        });

        scope.post('/v1/lmc/marketplace/items/:id/probe', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const { id } = parse(itemParamsSchema, req.params);
            assertProbeRateLimit(actor.id);
            let identity: MarketplaceRuntimeIdentity | null = null;
            if (deps.loadAccountIdentity) {
                try {
                    identity = await deps.loadAccountIdentity(actor.id);
                } catch {
                    identity = null;
                }
            }
            const audienceCtx = await loadAudienceCtx(actor.id);
            if (!isGroupBotSession(actor)) {
                await marketplaceStore.ensureAccountMcpOAuthFresh(actor.id, actor.role, {
                    itemId: id,
                    identity,
                    audienceCtx,
                    httpDeps: deps.oauthHttpDeps,
                }).catch(() => undefined);
            }
            const target = marketplaceStore.resolveMcpItemForProbe(actor.id, actor.role, id, identity, audienceCtx);
            const allowedPersonalPrivateIps = target.kind === 'resolved'
                && (target.allowPersonalBoundPc === true || target.isPersonalOwned === true)
                && !target.isAdminControlled
                && !isGroupBotSession(actor)
                && deps.resolveAllowedPersonalPrivateIps
                ? await deps.resolveAllowedPersonalPrivateIps(actor.id).catch(() => [])
                : undefined;
            return probeMarketplaceMcpItem(target, {
                ...(deps.oauthHttpDeps ?? {}),
                ...(allowedPersonalPrivateIps && allowedPersonalPrivateIps.length > 0 ? { allowedPersonalPrivateIps } : {}),
            });
        });

        // ── Remote MCP Standard OAuth 2.0 Authorization (RFC 9728 / 8414 / 7591 / PKCE S256) ──

        scope.get('/v1/lmc/marketplace/items/:id/oauth/status', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可读取个人 OAuth 授权状态');
            }
            const { id } = parse(itemParamsSchema, req.params);
            const specScope = specialistServiceScope(actor);
            if (specScope) {
                const allowed = deps.resolveSpecialistAllowedItemIds?.(specScope.specialistId, specScope.specialistRunId) ?? [];
                if (allowed.length > 0 && !allowed.includes(id)) {
                    throw new AccessError(403, 'specialist_mcp_not_allowed', '该数字专员未被授权访问此服务端转发 MCP');
                }
            }
            let identity: MarketplaceRuntimeIdentity | null = null;
            if (deps.loadAccountIdentity) {
                try {
                    identity = await deps.loadAccountIdentity(actor.id);
                } catch {
                    identity = null;
                }
            }
            const audienceCtx = await loadAudienceCtx(actor.id);
            return marketplaceStore.getMcpOAuthStatus(actor.id, actor.role, id, identity, audienceCtx);
        });

        scope.post('/v1/lmc/marketplace/items/:id/oauth/start', { bodyLimit: 16 * 1024 }, async (req, reply) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可发起 OAuth 2.0 授权');
            }
            const { id } = parse(itemParamsSchema, req.params);
            assertProbeRateLimit(actor.id);
            const body = parse(McpOAuthStartInputSchema, req.body ?? {});
            let identity: MarketplaceRuntimeIdentity | null = null;
            if (deps.loadAccountIdentity) {
                try {
                    identity = await deps.loadAccountIdentity(actor.id);
                } catch {
                    identity = null;
                }
            }
            const audienceCtx = await loadAudienceCtx(actor.id);
            const target = marketplaceStore.resolveMcpOAuthTarget(actor.id, actor.role, id, identity, audienceCtx);

            const bodyOverrideAs = body.authorizationServer?.trim();
            if (bodyOverrideAs && target.isAdminControlled && actor.role !== 'admin') {
                throw new AccessError(403, 'admin_required', '非管理员不可覆盖团队 MCP 的授权服务器地址');
            }
            const explicitAs = bodyOverrideAs || target.oauthConfig?.authorizationServer?.trim();
            // Only trust authorization-server endpoints for RFC1918/HTTP when the caller is an admin
            // OR the server came strictly from admin-controlled item metadata/PRM (never member request body).
            const allowPrivateAuthEndpoints = actor.role === 'admin' || (target.isAdminControlled && !bodyOverrideAs);

            const discovered = await discoverMcpOAuthMetadata(
                {
                    mcpUrl: target.resourceUrl,
                    isAdminControlled: target.isAdminControlled,
                    allowPrivateAuthEndpoints,
                    ...(explicitAs ? { explicitAuthorizationServer: explicitAs } : {}),
                },
                deps.oauthHttpDeps,
            );
            if (!discovered) {
                throw new AccessError(
                    400,
                    'oauth_discovery_failed',
                    '未能从该远程 MCP 自动发现 OAuth 2.0 授权元数据，请确认服务端支持标准 MCP OAuth 2.0 或在高级选项中指定授权服务器地址',
                );
            }

            const webRedirectUri = `${deps.origin.replace(/\/+$/, '')}/v1/lmc/marketplace/oauth/callback`;
            let redirectUri = webRedirectUri;
            let deliveryMode: OAuthDeliveryMode = 'web_callback';
            let clientId = body.clientId?.trim() || target.oauthConfig?.clientId?.trim();
            let clientSecret = body.clientSecret?.trim();
            let tokenEndpointAuthMethod: OAuthTokenEndpointAuthMethod = 'none';
            let dynamicallyRegistered = false;

            const canReuseDynamicClient = (expectedRedirectUri: string): boolean => Boolean(
                target.existingOAuth?.clientId
                && target.existingOAuth.issuer === discovered.issuer
                && target.existingOAuth.tokenEndpoint === discovered.tokenEndpoint
                && target.existingOAuth.redirectUri === expectedRedirectUri
                && target.existingOAuth.dynamicallyRegistered
                && (!target.existingOAuth.sealedClientSecret || Boolean(target.existingClientSecret)),
            );

            if (clientId) {
                if (!clientSecret && target.existingOAuth?.clientId === clientId && target.existingClientSecret) {
                    clientSecret = target.existingClientSecret;
                }
                if (clientSecret) {
                    tokenEndpointAuthMethod = discovered.tokenEndpointAuthMethodsSupported.includes('client_secret_basic')
                        && !discovered.tokenEndpointAuthMethodsSupported.includes('client_secret_post')
                        ? 'client_secret_basic'
                        : 'client_secret_post';
                } else {
                    tokenEndpointAuthMethod = 'none';
                }
            } else if (canReuseDynamicClient(webRedirectUri)) {
                clientId = target.existingOAuth!.clientId;
                clientSecret = target.existingClientSecret;
                tokenEndpointAuthMethod = target.existingOAuth!.tokenEndpointAuthMethod;
                dynamicallyRegistered = true;
            } else if (canReuseDynamicClient(LOOPBACK_OAUTH_REDIRECT_URI)) {
                clientId = target.existingOAuth!.clientId;
                clientSecret = target.existingClientSecret;
                tokenEndpointAuthMethod = target.existingOAuth!.tokenEndpointAuthMethod;
                dynamicallyRegistered = true;
                redirectUri = LOOPBACK_OAUTH_REDIRECT_URI;
                deliveryMode = 'manual_loopback';
            } else if (discovered.registrationEndpoint) {
                try {
                    const reg = await registerOAuthClient(
                        {
                            registrationEndpoint: discovered.registrationEndpoint,
                            redirectUri: webRedirectUri,
                            tokenEndpointAuthMethodsSupported: discovered.tokenEndpointAuthMethodsSupported,
                            isAdminControlled: allowPrivateAuthEndpoints,
                        },
                        deps.oauthHttpDeps,
                    );
                    clientId = reg.clientId;
                    clientSecret = reg.clientSecret;
                    tokenEndpointAuthMethod = reg.tokenEndpointAuthMethod;
                    dynamicallyRegistered = true;
                } catch (err) {
                    const rejectedRedirect = err instanceof AccessError
                        && err.code === 'oauth_dcr_failed'
                        && err.details?.redirectUriRejected === true
                        && webRedirectUri !== LOOPBACK_OAUTH_REDIRECT_URI;
                    if (!rejectedRedirect) throw err;
                    // Upstream DCR enforces a loopback/IDE redirect_uri whitelist (rejecting self-hosted web origins):
                    // retry once with the dedicated RFC 8252 loopback URI and complete via authenticated URL paste.
                    const reg = await registerOAuthClient(
                        {
                            registrationEndpoint: discovered.registrationEndpoint,
                            redirectUri: LOOPBACK_OAUTH_REDIRECT_URI,
                            tokenEndpointAuthMethodsSupported: discovered.tokenEndpointAuthMethodsSupported,
                            isAdminControlled: allowPrivateAuthEndpoints,
                        },
                        deps.oauthHttpDeps,
                    );
                    clientId = reg.clientId;
                    clientSecret = reg.clientSecret;
                    tokenEndpointAuthMethod = reg.tokenEndpointAuthMethod;
                    dynamicallyRegistered = true;
                    redirectUri = LOOPBACK_OAUTH_REDIRECT_URI;
                    deliveryMode = 'manual_loopback';
                }
            } else {
                throw new AccessError(
                    400,
                    'oauth_client_id_required',
                    '该 OAuth 授权服务器未开启 RFC 7591 动态注册，请填写预注册的 Client ID 与 Client Secret',
                );
            }

            const requestedScopes = body.scopes?.length
                ? body.scopes
                : (target.oauthConfig?.scopes?.length ? target.oauthConfig.scopes : discovered.scopesSupported);

            let browserBindHash: string | undefined;
            const requiresHandoff = deliveryMode === 'web_callback' && actor.tokenKind !== 'web';
            if (deliveryMode === 'web_callback' && !requiresHandoff) {
                const bindToken = randomBytes(32).toString('base64url');
                browserBindHash = hashOAuthBindToken(bindToken);
                const secureFlag = deps.origin.startsWith('https:') ? '; Secure' : '';
                reply.header(
                    'Set-Cookie',
                    `${OAUTH_BIND_COOKIE_NAME}=${bindToken}; Path=/v1/lmc/marketplace/oauth/callback; HttpOnly; SameSite=Lax; Max-Age=600${secureFlag}`,
                );
            }

            const { tx, authorizeUrl: upstreamAuthorizeUrl } = marketplaceOAuthTransactions.create({
                accountId: actor.id,
                itemId: target.itemId,
                deliveryMode,
                isAdminControlled: target.isAdminControlled,
                allowPrivateAuthEndpoints,
                resourceUrl: target.resourceUrl,
                resource: discovered.resource,
                issuer: discovered.issuer,
                authorizationEndpoint: discovered.authorizationEndpoint,
                tokenEndpoint: discovered.tokenEndpoint,
                ...(discovered.registrationEndpoint ? { registrationEndpoint: discovered.registrationEndpoint } : {}),
                tokenEndpointAuthMethod,
                clientId,
                ...(clientSecret ? { clientSecret } : {}),
                dynamicallyRegistered,
                scopes: requestedScopes,
                redirectUri,
                ...(requiresHandoff ? { requiresHandoff: true } : {}),
                ...(browserBindHash ? { browserBindHash } : {}),
            });

            // Non-web starts (device/session tokens) in web_callback mode route through a same-origin
            // authenticated handoff endpoint that verifies `lmc_session` and mints `lmc_mcp_oauth_bind`.
            const authorizeUrl = requiresHandoff
                ? `${deps.origin.replace(/\/+$/, '')}/v1/lmc/marketplace/oauth/handoff?state=${encodeURIComponent(tx.state)}`
                : upstreamAuthorizeUrl;

            return {
                itemId: target.itemId,
                authorizeUrl,
                stateExpiresAt: tx.expiresAt,
                issuer: discovered.issuer,
                resource: discovered.resource,
                scopes: requestedScopes,
                supportsDcr: discovered.supportsDcr,
                deliveryMode,
                ...(deliveryMode === 'manual_loopback' ? { callbackHintRedirectUri: redirectUri } : {}),
            };
        });

        scope.post('/v1/lmc/marketplace/items/:id/oauth/complete', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可完成个人 OAuth 2.0 授权');
            }
            const { id } = parse(itemParamsSchema, req.params);
            assertProbeRateLimit(actor.id);
            const body = parse(McpOAuthCompleteInputSchema, req.body ?? {});

            let parsedUrl: URL;
            try {
                parsedUrl = new URL(body.callbackUrl.trim());
            } catch {
                throw new AccessError(400, 'oauth_invalid_callback_url', '回调链接格式无效，请完整复制浏览器地址栏中的跳转地址');
            }
            const rawState = parsedUrl.searchParams.get('state')?.trim() ?? '';
            if (!rawState) {
                throw new AccessError(400, 'oauth_invalid_callback_url', '回调链接缺少 state 参数，请确认复制了跳转后的完整地址');
            }
            const peeked = marketplaceOAuthTransactions.peek(rawState);
            if (
                !peeked
                || peeked.deliveryMode !== 'manual_loopback'
                || peeked.accountId !== actor.id
                || peeked.itemId !== id
            ) {
                throw new AccessError(400, 'invalid_state', '本次授权状态已过期或与当前账号不匹配，请重新点击「去授权」后粘贴最新跳转链接');
            }

            const { code: rawCode, error: rawError, iss: rawIss } = parseManualOAuthCallbackUrl(body.callbackUrl, peeked.redirectUri);

            if (rawError) {
                marketplaceOAuthTransactions.consumeManualLoopback(rawState, actor.id, id);
                const safeErr = rawError.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'access_denied';
                throw new AccessError(400, 'oauth_provider_denied', `授权未完成：服务方返回取消或拒绝 (${safeErr})`);
            }
            if (rawIss && rawIss.replace(/\/+$/, '') !== peeked.issuer.replace(/\/+$/, '')) {
                marketplaceOAuthTransactions.consumeManualLoopback(rawState, actor.id, id);
                throw new AccessError(400, 'issuer_mismatch', '回调中的授权服务器标识与发起方不一致，已拒绝保存令牌');
            }
            if (!rawCode || rawCode.length > 4096) {
                throw new AccessError(400, 'missing_code', '回调链接中未包含有效的授权码 (code)，请确认复制了跳转后的完整地址');
            }

            const tx = marketplaceOAuthTransactions.consumeManualLoopback(rawState, actor.id, id);
            if (!tx) {
                throw new AccessError(400, 'invalid_state', '本次授权状态已使用或已过期，请重新发起授权');
            }

            const token = await exchangeOAuthAuthorizationCode({ tx, code: rawCode }, deps.oauthHttpDeps);
            let identity: MarketplaceRuntimeIdentity | null = null;
            if (deps.loadAccountIdentity) {
                try {
                    identity = await deps.loadAccountIdentity(actor.id);
                } catch {
                    identity = null;
                }
            }
            const audienceCtx = await loadAudienceCtx(actor.id);
            const oauthStatus = marketplaceStore.saveAccountMcpOAuthGrant(
                actor.id,
                actor.role,
                tx.itemId,
                {
                    resourceUrl: tx.resourceUrl,
                    resource: tx.resource,
                    issuer: tx.issuer,
                    authorizationEndpoint: tx.authorizationEndpoint,
                    tokenEndpoint: tx.tokenEndpoint,
                    registrationEndpoint: tx.registrationEndpoint,
                    redirectUri: tx.redirectUri,
                    allowPrivateEndpoints: tx.allowPrivateAuthEndpoints,
                    tokenEndpointAuthMethod: tx.tokenEndpointAuthMethod,
                    clientId: tx.clientId,
                    clientSecret: tx.clientSecret,
                    dynamicallyRegistered: tx.dynamicallyRegistered,
                    scopes: token.scopes?.length ? token.scopes : tx.scopes,
                    accessToken: token.accessToken,
                    refreshToken: token.refreshToken,
                    tokenType: token.tokenType,
                    expiresAt: token.expiresAt,
                },
                identity,
                audienceCtx,
            );
            return {
                ok: true,
                itemId: tx.itemId,
                oauthStatus,
                ...marketplaceStore.getRevisions(
                    actor.id,
                    actor.role,
                    identity,
                    audienceCtx ? { audienceContext: audienceCtx } : undefined,
                ),
            };
        });

        scope.get('/v1/lmc/marketplace/oauth/handoff', async (req, reply) => {
            const q = (req.query ?? {}) as Record<string, unknown>;
            const rawState = typeof q.state === 'string' ? q.state.trim() : '';
            const confirmFlag = q.confirm === '1';

            const sendHandoffError = (opts: { title: string; message: string; errorCode: string; statusCode?: number; itemId?: string }) => {
                const { html, cspHeader } = renderOAuthCallbackHtml({
                    ok: false,
                    itemId: opts.itemId,
                    title: opts.title,
                    message: opts.message,
                    errorCode: opts.errorCode,
                    targetOrigin: deps.origin,
                });
                return reply
                    .code(opts.statusCode ?? 400)
                    .header('Content-Type', 'text/html; charset=utf-8')
                    .header('Content-Security-Policy', cspHeader)
                    .header('Referrer-Policy', 'no-referrer')
                    .header('X-Content-Type-Options', 'nosniff')
                    .send(html);
            };

            const tx = marketplaceOAuthTransactions.peek(rawState);
            if (!tx || !tx.requiresHandoff) {
                return sendHandoffError({
                    title: '授权链接已失效',
                    message: '本次 OAuth 授权发起链接已过期或已被使用，请重新发起授权。',
                    errorCode: 'invalid_state',
                });
            }

            const sessionCookies = readSessionCookies(req.headers.cookie);
            if (sessionCookies.length === 0 && !confirmFlag) {
                // Cross-site links from external apps omit SameSite=Strict `lmc_session` on the first hop;
                // present a clean same-origin confirmation button whose click carries `lmc_session`.
                const { html, cspHeader } = renderOAuthHandoffConfirmHtml({
                    confirmPath: `/v1/lmc/marketplace/oauth/handoff?state=${encodeURIComponent(tx.state)}&confirm=1`,
                    issuer: tx.issuer,
                });
                return reply
                    .code(200)
                    .header('Content-Type', 'text/html; charset=utf-8')
                    .header('Content-Security-Policy', cspHeader)
                    .header('Referrer-Policy', 'no-referrer')
                    .header('X-Content-Type-Options', 'nosniff')
                    .send(html);
            }

            let matchedAccountId: string | null = null;
            for (const tok of sessionCookies) {
                const verified = await deps.verifyToken(tok);
                if (verified && verified.kind === 'web' && verified.userId === tx.accountId) {
                    const acct = await deps.loadAccountRole(verified.userId);
                    if (acct && acct.enabled) {
                        matchedAccountId = acct.id;
                        break;
                    }
                }
            }
            if (!matchedAccountId) {
                return sendHandoffError({
                    itemId: tx.itemId,
                    title: '需要登录本人 Yulor 账号',
                    message: '请先在当前浏览器登录发起本次授权的同一个 Yulor 账号，然后再打开此链接继续授权。',
                    errorCode: 'account_mismatch',
                    statusCode: 403,
                });
            }

            const bindToken = randomBytes(32).toString('base64url');
            const boundTx = marketplaceOAuthTransactions.completeHandoff(tx.state, hashOAuthBindToken(bindToken));
            if (!boundTx) {
                return sendHandoffError({
                    itemId: tx.itemId,
                    title: '授权链接已使用',
                    message: '该授权链接已被消费，请重新发起授权。',
                    errorCode: 'invalid_state',
                });
            }
            const secureFlag = deps.origin.startsWith('https:') ? '; Secure' : '';
            return reply
                .code(302)
                .header(
                    'Set-Cookie',
                    `${OAUTH_BIND_COOKIE_NAME}=${bindToken}; Path=/v1/lmc/marketplace/oauth/callback; HttpOnly; SameSite=Lax; Max-Age=600${secureFlag}`,
                )
                .header('Referrer-Policy', 'no-referrer')
                .header('Location', boundTx.upstreamAuthorizeUrl)
                .send();
        });

        scope.get('/v1/lmc/marketplace/oauth/callback', async (req, reply) => {
            const q = (req.query ?? {}) as Record<string, unknown>;
            const rawState = typeof q.state === 'string' ? q.state : '';
            const rawCode = typeof q.code === 'string' ? q.code.trim() : '';
            const rawError = typeof q.error === 'string' ? q.error.trim() : '';
            const rawIss = typeof q.iss === 'string' ? q.iss.trim() : '';

            const sendHtml = (opts: { ok: boolean; itemId?: string; title: string; message: string; errorCode?: string; statusCode?: number }) => {
                const { html, cspHeader } = renderOAuthCallbackHtml({
                    ok: opts.ok,
                    itemId: opts.itemId,
                    title: opts.title,
                    message: opts.message,
                    errorCode: opts.errorCode,
                    targetOrigin: deps.origin,
                });
                const secureFlag = deps.origin.startsWith('https:') ? '; Secure' : '';
                return reply
                    .code(opts.statusCode ?? (opts.ok ? 200 : 400))
                    .header('Set-Cookie', `${OAUTH_BIND_COOKIE_NAME}=; Path=/v1/lmc/marketplace/oauth/callback; HttpOnly; SameSite=Lax; Max-Age=0${secureFlag}`)
                    .header('Content-Type', 'text/html; charset=utf-8')
                    .header('Content-Security-Policy', cspHeader)
                    .header('Referrer-Policy', 'no-referrer')
                    .header('X-Content-Type-Options', 'nosniff')
                    .send(html);
            };

            const tx = marketplaceOAuthTransactions.consumeWebCallback(rawState);
            if (!tx) {
                return sendHtml({
                    ok: false,
                    title: '授权会话已失效',
                    message: '本次 OAuth 授权状态已过期或已被使用，请返回 Yulor 能力市场重新点击授权。',
                    errorCode: 'invalid_state',
                });
            }

            const bindCookie = readNamedCookie(req.headers.cookie, OAUTH_BIND_COOKIE_NAME);
            if (!tx.browserBindHash || !verifyOAuthBindHash(bindCookie, tx.browserBindHash)) {
                return sendHtml({
                    ok: false,
                    itemId: tx.itemId,
                    title: '浏览器会话校验失败',
                    message: '请在发起授权的同一个已登录浏览器窗口中完成 OAuth 登录。',
                    errorCode: 'browser_session_mismatch',
                    statusCode: 403,
                });
            }

            if (rawError) {
                const safeErr = rawError.replace(/[^A-Za-z0-9._-]/g, '').slice(0, 64) || 'access_denied';
                return sendHtml({
                    ok: false,
                    itemId: tx.itemId,
                    title: '授权未完成',
                    message: `授权服务器返回取消或拒绝 (${safeErr})，请返回 Yulor 按需重试。`,
                    errorCode: safeErr,
                });
            }

            if (rawIss && rawIss.replace(/\/+$/, '') !== tx.issuer.replace(/\/+$/, '')) {
                return sendHtml({
                    ok: false,
                    itemId: tx.itemId,
                    title: '授权来源校验失败',
                    message: '回调中的授权服务器标识与发起方不一致，已拒绝保存令牌。',
                    errorCode: 'issuer_mismatch',
                });
            }

            if (!rawCode || rawCode.length > 4096) {
                return sendHtml({
                    ok: false,
                    itemId: tx.itemId,
                    title: '缺少授权码',
                    message: '回调未包含有效的授权码，请返回 Yulor 重新发起授权。',
                    errorCode: 'missing_code',
                });
            }

            const account = await deps.loadAccountRole(tx.accountId);
            if (!account || !account.enabled) {
                return sendHtml({
                    ok: false,
                    itemId: tx.itemId,
                    title: '账号不可用',
                    message: '发起授权的 Yulor 账号当前已停用或不可用。',
                    errorCode: 'account_unavailable',
                    statusCode: 403,
                });
            }

            try {
                const token = await exchangeOAuthAuthorizationCode({ tx, code: rawCode }, deps.oauthHttpDeps);
                let identity: MarketplaceRuntimeIdentity | null = null;
                if (deps.loadAccountIdentity) {
                    try {
                        identity = await deps.loadAccountIdentity(account.id);
                    } catch {
                        identity = null;
                    }
                }
                const audienceCtx = await loadAudienceCtx(account.id);
                marketplaceStore.saveAccountMcpOAuthGrant(
                    account.id,
                    account.role,
                    tx.itemId,
                    {
                        resourceUrl: tx.resourceUrl,
                        resource: tx.resource,
                        issuer: tx.issuer,
                        authorizationEndpoint: tx.authorizationEndpoint,
                        tokenEndpoint: tx.tokenEndpoint,
                        registrationEndpoint: tx.registrationEndpoint,
                        redirectUri: tx.redirectUri,
                        allowPrivateEndpoints: tx.allowPrivateAuthEndpoints,
                        tokenEndpointAuthMethod: tx.tokenEndpointAuthMethod,
                        clientId: tx.clientId,
                        clientSecret: tx.clientSecret,
                        dynamicallyRegistered: tx.dynamicallyRegistered,
                        scopes: token.scopes?.length ? token.scopes : tx.scopes,
                        accessToken: token.accessToken,
                        refreshToken: token.refreshToken,
                        tokenType: token.tokenType,
                        expiresAt: token.expiresAt,
                    },
                    identity,
                    audienceCtx,
                );
                return sendHtml({
                    ok: true,
                    itemId: tx.itemId,
                    title: 'OAuth 2.0 授权成功',
                    message: token.refreshToken
                        ? '已安全加密保存访问令牌与自动续签凭据，正在返回 Yulor…'
                        : '已安全加密保存访问令牌，正在返回 Yulor…',
                });
            } catch (err) {
                const code = err instanceof AccessError ? err.code : 'token_exchange_failed';
                const message = err instanceof AccessError ? err.message : '换取 OAuth 访问令牌失败，请稍后重试。';
                return sendHtml({
                    ok: false,
                    itemId: tx.itemId,
                    title: '授权换取令牌失败',
                    message,
                    errorCode: code,
                    statusCode: 502,
                });
            }
        });

        scope.delete('/v1/lmc/marketplace/items/:id/oauth', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可断开个人 OAuth 授权');
            }
            const { id } = parse(itemParamsSchema, req.params);
            const result = marketplaceStore.deleteAccountMcpOAuthGrant(actor.id, id);
            return { success: true, ...result };
        });

        scope.post('/v1/lmc/marketplace/custom', { bodyLimit: 512 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const input = parse(CustomItemInputSchema, req.body);
            const actorName = await loadActorName(actor.id);
            const item = marketplaceStore.createPersonalItem(actor.id, input, actor.role, { actorName });
            return { item };
        });

        const notifyIfEnteredPendingReview = (
            prevStatus: string | null,
            actorId: string,
            item: { name: string; kind: string; communityShare?: { sharedItemId: string; status: string } },
            fallbackAuthor?: { name?: string | null; department?: string | null } | null,
        ) => {
            if (!deps.onCommunityPendingReview) return;
            const nextShare = item.communityShare;
            if (!nextShare || nextShare.status !== 'pending_review' || prevStatus === 'pending_review') return;
            const summary = marketplaceStore.getCommunityItemSummary(nextShare.sharedItemId);
            void Promise.resolve().then(() => deps.onCommunityPendingReview!({
                sharedItemId: nextShare.sharedItemId,
                itemName: summary?.name || item.name,
                kind: summary?.kind || item.kind,
                authorAccountId: actorId,
                authorName: summary?.authorName || fallbackAuthor?.name || null,
                authorDepartment: summary?.authorDepartment || fallbackAuthor?.department || null,
                isResubmission: prevStatus !== null,
            })).catch(() => undefined);
        };

        scope.patch('/v1/lmc/marketplace/custom/:id', { bodyLimit: 512 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const { id } = parse(itemParamsSchema, req.params);
            const patch = parse(CustomItemPatchSchema, req.body ?? {});
            const actorName = await loadActorName(actor.id);
            const prevStatus = marketplaceStore.getCommunityItemSummary(communityItemIdFor(actor.id, id))?.status ?? null;
            const item = marketplaceStore.updatePersonalItem(actor.id, id, patch, actor.role, { actorName });
            notifyIfEnteredPendingReview(prevStatus, actor.id, item, { name: actorName });
            return { item };
        });

        scope.get('/v1/lmc/marketplace/custom/:id/versions', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可读取能力版本历史');
            }
            const { id } = parse(itemParamsSchema, req.params);
            return marketplaceStore.listPersonalItemVersions(actor.id, id);
        });

        scope.post('/v1/lmc/marketplace/custom/:id/rollback', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可回滚能力版本');
            }
            const { id } = parse(itemParamsSchema, req.params);
            const { targetVersion, changeNote } = parse(CapabilityRollbackInputSchema, req.body ?? {});
            const actorName = await loadActorName(actor.id);
            const prevStatus = marketplaceStore.getCommunityItemSummary(communityItemIdFor(actor.id, id))?.status ?? null;
            const result = marketplaceStore.rollbackPersonalItem(actor.id, id, targetVersion, actor.role, { changeNote, actorName });
            notifyIfEnteredPendingReview(prevStatus, actor.id, result.item, { name: actorName });
            return result;
        });

        scope.delete('/v1/lmc/marketplace/custom/:id', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const { id } = parse(itemParamsSchema, req.params);
            marketplaceStore.deletePersonalItem(actor.id, id);
            return { success: true };
        });

        // ── Team-Shared (Community) Capabilities ─────────────────────────────

        // Sharing and likes are deliberate acts of a signed-in person: browser or owner device only.
        scope.post('/v1/lmc/marketplace/custom/:id/share', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const { id } = parse(itemParamsSchema, req.params);
            const { shared } = parse(CommunityShareInputSchema, req.body);
            let author: { name: string; department?: string } | null = null;
            if (shared && deps.loadAuthorProfile) {
                try {
                    author = await deps.loadAuthorProfile(actor.id);
                } catch {
                    author = null;
                }
            }
            const prevStatus = marketplaceStore.getCommunityItemSummary(communityItemIdFor(actor.id, id))?.status ?? null;
            const item = marketplaceStore.shareCustomItem(actor.id, actor.role, id, shared, author ?? { name: '' });
            if (shared) {
                notifyIfEnteredPendingReview(prevStatus, actor.id, item, author);
            }
            return { item };
        });

        scope.post('/v1/lmc/marketplace/community/:id/like', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const { id } = parse(itemParamsSchema, req.params);
            const { liked } = parse(CommunityLikeInputSchema, req.body ?? {});
            return marketplaceStore.likeCommunityItem(actor.id, id, liked);
        });

        scope.get('/v1/lmc/marketplace/community/:id/versions', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可读取能力版本历史');
            }
            const { id } = parse(itemParamsSchema, req.params);
            return marketplaceStore.listCommunityItemVersions(actor.id, actor.role, id);
        });

        scope.post('/v1/lmc/marketplace/items/:id/invoke', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可上报个人能力调用');
            }
            const { id } = parse(itemParamsSchema, req.params);
            parse(ItemInvokeInputSchema, req.body ?? {});
            return marketplaceStore.recordItemInvocation(actor.id, id);
        });

        // ── Marketplace Discussion Comments ──────────────────────────────────

        scope.get('/v1/lmc/marketplace/items/:id/comments', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可读取能力市场评论');
            }
            if (!honorStore.getCommunityConfig().marketplaceCommentsEnabled) {
                throw new AccessError(403, 'feature_disabled', '管理员已关闭能力市场评论功能');
            }
            const { id } = parse(itemParamsSchema, req.params);
            const audienceCtx = await loadAudienceCtx(actor.id);
            const target = marketplaceStore.resolveCommentTarget(actor.id, actor.role, id, audienceCtx);
            const isManager = canManageTeamCapabilities(actor.role);
            const records = marketplaceCommentStore.list(target.itemId);
            const comments = records.map((rec) => toMarketplaceCommentView(rec, actor.id, isManager));
            return {
                itemId: target.itemId,
                comments,
                total: comments.length,
                canComment: target.canPostComment && actor.tokenKind !== 'session',
            };
        });

        scope.post('/v1/lmc/marketplace/items/:id/comments', { bodyLimit: 8192 }, async (req, reply) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (!honorStore.getCommunityConfig().marketplaceCommentsEnabled) {
                throw new AccessError(403, 'feature_disabled', '管理员已关闭能力市场评论功能');
            }
            const { id } = parse(itemParamsSchema, req.params);
            const { body, tag, replyToCommentId } = parse(MarketplaceCommentCreateInputSchema, req.body ?? {});
            // Load async metadata before synchronous store read-modify-write.
            const [audienceCtx, profile] = await Promise.all([
                loadAudienceCtx(actor.id),
                deps.loadAuthorProfile
                    ? deps.loadAuthorProfile(actor.id).catch(() => null)
                    : Promise.resolve(null),
            ]);
            const target = marketplaceStore.resolveCommentTarget(actor.id, actor.role, id, audienceCtx);
            if (!target.canPostComment) {
                throw new AccessError(409, 'comments_closed', '当前状态的能力暂不支持新增评论');
            }
            assertMarketplaceCommentRateLimit(actor.id);
            const isManager = canManageTeamCapabilities(actor.role);
            const isAuthor = Boolean(target.authorAccountId && target.authorAccountId === actor.id);
            const authorName = profile?.name?.trim() || '团队成员';
            const authorDepartment = profile?.department?.trim() || null;
            const { comment, commentCount } = marketplaceCommentStore.add({
                itemId: target.itemId,
                authorAccountId: actor.id,
                authorName,
                authorDepartment,
                body,
                tag: tag ?? null,
                replyToCommentId: replyToCommentId ?? null,
                isAuthor,
                isOfficial: isManager,
            });
            const hasNotifyRecipient = (target.authorAccountId && target.authorAccountId !== actor.id)
                || (comment.replyToAuthorAccountId && comment.replyToAuthorAccountId !== actor.id);
            if (deps.onCommentCreated && hasNotifyRecipient) {
                void (async () => {
                    let verifiedReplyRecipient: string | null = null;
                    if (comment.replyToAuthorAccountId && comment.replyToAuthorAccountId !== actor.id) {
                        const replyAcct = await deps.loadAccountRole(comment.replyToAuthorAccountId).catch(() => null);
                        if (replyAcct && replyAcct.enabled) {
                            const replyAudience = await loadAudienceCtx(replyAcct.id);
                            try {
                                marketplaceStore.resolveCommentTarget(replyAcct.id, replyAcct.role, target.itemId, replyAudience);
                                verifiedReplyRecipient = replyAcct.id;
                            } catch {
                                verifiedReplyRecipient = null;
                            }
                        }
                    }
                    const authorRecipient = target.authorAccountId && target.authorAccountId !== actor.id
                        ? target.authorAccountId
                        : null;
                    if (!authorRecipient && !verifiedReplyRecipient) return;
                    await deps.onCommentCreated!({
                        actorAccountId: actor.id,
                        actorName: authorName,
                        actorDepartment: authorDepartment,
                        authorAccountId: authorRecipient,
                        replyToAuthorAccountId: verifiedReplyRecipient,
                        itemId: target.itemId,
                        itemName: target.name,
                        kind: target.kind,
                        tag: comment.tag ?? null,
                        body: comment.body,
                    });
                })().catch(() => undefined);
            }
            reply.code(201);
            return {
                itemId: target.itemId,
                comment: toMarketplaceCommentView(comment, actor.id, isManager),
                commentCount,
            };
        });

        scope.post('/v1/lmc/marketplace/items/:id/comments/:commentId/like', { bodyLimit: 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (!honorStore.getCommunityConfig().marketplaceCommentsEnabled) {
                throw new AccessError(403, 'feature_disabled', '管理员已关闭能力市场评论功能');
            }
            const { id, commentId } = parse(itemCommentParamsSchema, req.params);
            const { liked } = parse(MarketplaceCommentLikeInputSchema, req.body ?? {});
            const audienceCtx = await loadAudienceCtx(actor.id);
            const target = marketplaceStore.resolveCommentTarget(actor.id, actor.role, id, audienceCtx);
            assertMarketplaceCommentLikeRateLimit(actor.id);
            const result = marketplaceCommentStore.toggleLike(target.itemId, commentId, actor.id, liked);
            return {
                itemId: target.itemId,
                ...result,
            };
        });

        scope.delete('/v1/lmc/marketplace/items/:id/comments/:commentId', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (!honorStore.getCommunityConfig().marketplaceCommentsEnabled) {
                throw new AccessError(403, 'feature_disabled', '管理员已关闭能力市场评论功能');
            }
            const { id, commentId } = parse(itemCommentParamsSchema, req.params);
            const audienceCtx = await loadAudienceCtx(actor.id);
            const target = marketplaceStore.resolveCommentTarget(actor.id, actor.role, id, audienceCtx);
            const { commentCount } = marketplaceCommentStore.remove(target.itemId, commentId, {
                id: actor.id,
                role: actor.role,
            });
            return {
                success: true,
                itemId: target.itemId,
                commentId,
                commentCount,
            };
        });

        scope.post('/v1/lmc/marketplace/admin/community/:id/review', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireMarketplaceWebManager(req);
            const { id } = parse(itemParamsSchema, req.params);
            const { action, reason } = parse(CommunityReviewInputSchema, req.body);
            const before = marketplaceStore.getCommunityItemSummary(id);
            const result = marketplaceStore.reviewCommunityItem(actor.id, id, action, reason, actor.role);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                targetAccountId: result.item.authorAccountId,
                action: `marketplace.community.${action}`,
                detail: { sharedItemId: id, status: result.item.status },
            });
            if (deps.onCommunityReviewed) {
                const stateChanged =
                    (action === 'approve' && before?.status !== 'published')
                    || (action === 'reject' && before?.status !== 'rejected')
                    || (action === 'takedown' && before?.status !== 'taken_down')
                    || (action === 'promote' && !before?.promoted);
                if (stateChanged) {
                    const effectiveAction = action === 'approve' && before?.status === 'taken_down' ? 'restore' : action;
                    void Promise.resolve().then(() => deps.onCommunityReviewed!({
                        actorAccountId: actor.id,
                        authorAccountId: result.item.authorAccountId,
                        itemId: id,
                        itemName: before?.name ?? id,
                        kind: before?.kind,
                        action: effectiveAction,
                        reason: reason ?? null,
                    })).catch(() => undefined);
                }
            }
            return result;
        });

        scope.post('/v1/lmc/marketplace/admin/community/:id/promote-to-team', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireMarketplaceWebAdmin(req);
            const { id } = parse(itemParamsSchema, req.params);
            const input = parse(CommunityPromoteToTeamInputSchema, req.body ?? {});
            const actorName = await loadActorName(actor.id);
            const result = marketplaceStore.promoteCommunityItemToTeam(actor.id, actor.role, id, input, { actorName });
            await deps.onAdminMutation?.({
                actorId: actor.id,
                targetAccountId: result.authorAccountId,
                action: 'marketplace.community.promote_to_team',
                detail: {
                    sharedItemId: id,
                    teamItemId: result.teamItemId,
                    kind: result.teamItem.kind,
                    policy: result.teamItem.policy,
                    migratedSubscribers: result.migratedSubscribers,
                },
            });
            if (deps.onCommunityReviewed) {
                void Promise.resolve().then(() => deps.onCommunityReviewed!({
                    actorAccountId: actor.id,
                    authorAccountId: result.authorAccountId,
                    itemId: result.teamItem.id,
                    itemName: result.teamItem.name,
                    kind: result.teamItem.kind,
                    action: 'promote_to_team',
                })).catch(() => undefined);
            }
            const audienceCtx = await loadAudienceCtx(actor.id);
            const item = marketplaceStore.getView(actor.id, actor.role, audienceCtx).items.find((i) => i.id === result.teamItemId);
            const revisions = marketplaceStore.getRevisions(actor.id, actor.role, undefined, audienceCtx ? { audienceContext: audienceCtx } : undefined);
            return {
                item,
                teamItemId: result.teamItemId,
                migratedSubscribers: result.migratedSubscribers,
                hotRevision: revisions.hotRevision,
                mcpRevision: revisions.mcpRevision,
            };
        });

        scope.post('/v1/lmc/marketplace/workflows/:id/render', { bodyLimit: 256 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const { id } = parse(itemParamsSchema, req.params);
            const body = parse(WorkflowRenderInputSchema, req.body ?? {});
            const audienceCtx = await loadAudienceCtx(actor.id);
            return marketplaceStore.renderWorkflow(actor.id, actor.role, id, body.inputs, audienceCtx);
        });

        // ── Beginner Prompt Suggestions & Prompt Optimizer ───────────────────

        scope.get('/v1/lmc/marketplace/prompt-suggestions', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const audienceCtx = await loadAudienceCtx(actor.id);
            const view = marketplaceStore.getView(actor.id, actor.role, audienceCtx);
            const enabledMcpNames = view.items
                .filter((i) => i.kind === 'mcp' && i.enabled && i.mcp?.serverName)
                .map((i) => i.mcp!.serverName);
            const activeWorkflows = view.items
                .filter((i) => i.kind === 'workflow' && i.enabled && i.workflow)
                .map((i) => ({
                    id: i.id,
                    name: i.name,
                    nameEn: i.nameEn,
                    description: i.description,
                    descriptionEn: i.descriptionEn,
                    slashCommand: i.workflow!.slashCommand,
                    content: i.workflow!.content,
                }));
            return {
                suggestions: buildPromptSuggestions({ enabledMcpNames, activeWorkflows }),
            };
        });

        scope.post('/v1/lmc/marketplace/prompt-optimize', { bodyLimit: 256 * 1024 }, async (req) => {
            await requireAuth(req, ['web', 'device', 'session']);
            const input = parse(PromptOptimizeInputSchema, req.body);
            return optimizePrompt(input);
        });

        scope.post('/v1/lmc/marketplace/composer-predict', { bodyLimit: 32 * 1024 }, async (req, reply) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const input = parse(ComposerPredictInputSchema, req.body);
            if (!consumeComposerPredictRateLimit(actor.id)) {
                return { prediction: null, source: 'rate_limited' as const };
            }
            const controller = new AbortController();
            const onResponseClose = () => {
                if (!reply.raw.writableEnded) controller.abort();
            };
            reply.raw.once('close', onResponseClose);
            try {
                return await predictComposerNextMessage(input, { signal: controller.signal });
            } finally {
                reply.raw.removeListener('close', onResponseClose);
            }
        });

        // ── Admin & Co-Admin Team Catalog & Policy APIs ──────────────────────

        scope.get('/v1/lmc/marketplace/admin/members', async (req) => {
            const actor = await requireMarketplaceManager(req);
            const allMembers = deps.listTeamAccounts ? await deps.listTeamAccounts() : [];
            const members = actor.role === 'admin'
                ? allMembers
                : allMembers.filter((m) => m.role !== 'admin');
            return { members };
        });

        scope.get('/v1/lmc/marketplace/admin/audience-options', async (req) => {
            await requireMarketplaceManager(req);
            if (deps.listAudienceOptions) {
                return deps.listAudienceOptions();
            }
            const allMembers = deps.listTeamAccounts ? await deps.listTeamAccounts() : [];
            return {
                departments: [],
                members: allMembers.map((m) => ({
                    id: m.id,
                    username: m.username,
                    displayName: m.username?.trim() || m.id,
                    role: m.role,
                    enabled: m.enabled,
                    deptIds: [],
                    deptPath: null,
                    topDeptName: null,
                })),
            };
        });

        scope.put('/v1/lmc/marketplace/admin/items/:id/policy', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id } = parse(itemParamsSchema, req.params);
            if (actor.role !== 'admin' && marketplaceStore.requiresFullAdminGrant(id)) {
                throw new AccessError(403, 'admin_required', '宿主机桌面控制策略仅限管理员修改');
            }
            const { policy, audience } = parse(AdminPolicyPatchSchema, req.body);
            const result = marketplaceStore.setAdminItemPolicy(id, policy, audience, actor.role);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                action: 'marketplace.policy.update',
                detail: { itemId: id, policy, ...(result.audience ? { audience: result.audience } : {}) },
            });
            const audienceCtx = await loadAudienceCtx(actor.id);
            const revisions = marketplaceStore.getRevisions(actor.id, actor.role, undefined, audienceCtx ? { audienceContext: audienceCtx } : undefined);
            return { ...result, hotRevision: revisions.hotRevision, mcpRevision: revisions.mcpRevision };
        });

        scope.put('/v1/lmc/marketplace/admin/items/:id/audience', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id } = parse(itemParamsSchema, req.params);
            const { audience } = parse(AdminAudiencePatchSchema, req.body);
            const result = marketplaceStore.setAdminItemAudience(id, audience, actor.role);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                action: 'marketplace.audience.update',
                detail: {
                    itemId: id,
                    mode: result.audience.mode,
                    deptCount: result.audience.deptIds.length,
                    accountCount: result.audience.accountIds.length,
                    excludeCount: result.audience.excludeAccountIds.length,
                },
            });
            const audienceCtx = await loadAudienceCtx(actor.id);
            const revisions = marketplaceStore.getRevisions(actor.id, actor.role, undefined, audienceCtx ? { audienceContext: audienceCtx } : undefined);
            return { ...result, hotRevision: revisions.hotRevision, mcpRevision: revisions.mcpRevision };
        });

        scope.post('/v1/lmc/marketplace/admin/items', { bodyLimit: 512 * 1024 }, async (req) => {
            const actor = await requireMarketplaceManager(req);
            const input = parse(CustomItemInputSchema, req.body);
            const actorName = await loadActorName(actor.id);
            const created = marketplaceStore.createAdminCatalogItem(actor.id, input, actor.role, { actorName });
            await deps.onAdminMutation?.({
                actorId: actor.id,
                action: 'marketplace.catalog.create',
                detail: { itemId: created.id, kind: created.kind, policy: created.policy, audienceMode: created.audience?.mode ?? 'all' },
            });
            const audienceCtx = await loadAudienceCtx(actor.id);
            return { item: marketplaceStore.getView(actor.id, actor.role, audienceCtx).items.find((i) => i.id === created.id) };
        });

        scope.patch('/v1/lmc/marketplace/admin/items/:id', { bodyLimit: 512 * 1024 }, async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id } = parse(itemParamsSchema, req.params);
            const patch = parse(CustomItemPatchSchema, req.body ?? {});
            const actorName = await loadActorName(actor.id);
            const updated = marketplaceStore.updateAdminCatalogItem(id, patch, actor.role, { actorId: actor.id, actorName });
            await deps.onAdminMutation?.({
                actorId: actor.id,
                action: 'marketplace.catalog.update',
                detail: { itemId: id, version: updated.version ?? 1, ...(updated.changeNote ? { changeNote: updated.changeNote } : {}) },
            });
            const audienceCtx = await loadAudienceCtx(actor.id);
            return { item: marketplaceStore.getView(actor.id, actor.role, audienceCtx).items.find((i) => i.id === id) };
        });

        scope.get('/v1/lmc/marketplace/admin/items/:id/versions', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (isGroupBotSession(actor)) {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可读取能力版本历史');
            }
            const { id } = parse(itemParamsSchema, req.params);
            const audienceCtx = await loadAudienceCtx(actor.id);
            return marketplaceStore.listAdminItemVersions(actor.id, actor.role, id, audienceCtx);
        });

        scope.post('/v1/lmc/marketplace/admin/items/:id/rollback', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id } = parse(itemParamsSchema, req.params);
            const { targetVersion, changeNote } = parse(CapabilityRollbackInputSchema, req.body ?? {});
            const actorName = await loadActorName(actor.id);
            const result = marketplaceStore.rollbackAdminCatalogItem(actor.id, id, targetVersion, actor.role, { changeNote, actorName });
            await deps.onAdminMutation?.({
                actorId: actor.id,
                action: 'marketplace.catalog.rollback',
                detail: { itemId: id, targetVersion, currentVersion: result.currentVersion },
            });
            const audienceCtx = await loadAudienceCtx(actor.id);
            return {
                item: marketplaceStore.getView(actor.id, actor.role, audienceCtx).items.find((i) => i.id === id),
                currentVersion: result.currentVersion,
                rolledBackFromVersion: result.rolledBackFromVersion,
            };
        });

        scope.delete('/v1/lmc/marketplace/admin/items/:id', async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id } = parse(itemParamsSchema, req.params);
            marketplaceStore.deleteAdminCatalogItem(id, actor.role);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                action: 'marketplace.catalog.delete',
                detail: { itemId: id },
            });
            return { success: true };
        });

        // ── Admin & Co-Admin Per-Member Managed Secrets & Managed Capabilities ──

        scope.get('/v1/lmc/accounts/:id/marketplace-managed', async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id: targetId } = parse(memberParamsSchema, req.params);
            const target = await deps.loadAccountRole(targetId);
            if (!target) throw new AccessError(404, 'not_found', '成员账号不存在');
            assertCanManageTargetMember(actor, target);
            const audienceCtx = await loadAudienceCtx(target.id);
            return marketplaceStore.getMemberManagedState(target.id, audienceCtx);
        });

        scope.put('/v1/lmc/accounts/:id/marketplace-managed/items/:itemId', { bodyLimit: 64 * 1024 }, async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id: targetId, itemId } = parse(memberItemParamsSchema, req.params);
            const target = await deps.loadAccountRole(targetId);
            if (!target) throw new AccessError(404, 'not_found', '成员账号不存在');
            assertCanManageTargetMember(actor, target, itemId);
            const patch = parse(ManagedItemOverridePatchSchema, req.body ?? {});
            const item = marketplaceStore.setMemberManagedItem(actor.id, target.id, itemId, patch);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                targetAccountId: target.id,
                action: 'marketplace.member_item.upsert',
                detail: { itemId, enabled: item.enabled, locked: item.locked, secretKeysCount: Object.keys(patch.secrets ?? {}).length },
            });
            return { item };
        });

        scope.delete('/v1/lmc/accounts/:id/marketplace-managed/items/:itemId', async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id: targetId, itemId } = parse(memberItemParamsSchema, req.params);
            const target = await deps.loadAccountRole(targetId);
            if (!target) throw new AccessError(404, 'not_found', '成员账号不存在');
            assertCanManageTargetMember(actor, target, itemId);
            const removed = marketplaceStore.deleteMemberManagedItem(target.id, itemId);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                targetAccountId: target.id,
                action: 'marketplace.member_item.delete',
                detail: { itemId, removed },
            });
            return { success: true, removed };
        });

        scope.put('/v1/lmc/accounts/:id/marketplace-managed/secrets/:key', { bodyLimit: 32 * 1024 }, async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id: targetId, key } = parse(memberSecretParamsSchema, req.params);
            const target = await deps.loadAccountRole(targetId);
            if (!target) throw new AccessError(404, 'not_found', '成员账号不存在');
            assertCanManageTargetMember(actor, target);
            const body = parse(ManagedSecretUpsertSchema, req.body ?? {});
            const secret = marketplaceStore.upsertMemberManagedSecret(actor.id, target.id, key, body);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                targetAccountId: target.id,
                action: 'marketplace.member_secret.upsert',
                detail: { key, injectAsEnv: secret.injectAsEnv, rotated: Boolean(body.value) },
            });
            return { secret };
        });

        scope.delete('/v1/lmc/accounts/:id/marketplace-managed/secrets/:key', async (req) => {
            const actor = await requireMarketplaceManager(req);
            const { id: targetId, key } = parse(memberSecretParamsSchema, req.params);
            const target = await deps.loadAccountRole(targetId);
            if (!target) throw new AccessError(404, 'not_found', '成员账号不存在');
            assertCanManageTargetMember(actor, target);
            const removed = marketplaceStore.deleteMemberManagedSecret(target.id, key);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                targetAccountId: target.id,
                action: 'marketplace.member_secret.delete',
                detail: { key, removed },
            });
            return { success: true, removed };
        });

        scope.delete('/v1/lmc/accounts/:id/marketplace-managed/all', async (req) => {
            const actor = await requireMarketplaceWebManager(req);
            const { id: targetId } = parse(memberParamsSchema, req.params);
            const target = await deps.loadAccountRole(targetId);
            if (!target) throw new AccessError(404, 'not_found', '成员账号不存在');
            assertCanManageTargetMember(actor, target);
            const result = marketplaceStore.wipeAllMemberManaged(target.id);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                targetAccountId: target.id,
                action: 'marketplace.member_managed.wipe_all',
                detail: result,
            });
            return { success: true, ...result };
        });

        // ── Trusted Agent Runtime Endpoints (Strictly reject browser 'web' tokens!) ──

        scope.get('/v1/lmc/marketplace/runtime', async (req) => {
            const actor = await requireAuth(req, ['device', 'session']);
            const groupSafeOnly = isGroupBotSession(actor);
            const quickAskOnly = !groupSafeOnly && isQuickAskSession(actor);
            const confidentialOnly = !groupSafeOnly && isConfidentialSession(actor);
            const specScope = (!groupSafeOnly && !quickAskOnly) ? specialistServiceScope(actor) : null;
            const specialistServiceOnly = Boolean(specScope);
            // Never load or mint a signed host/admin `${yulor:identityToken}` for a public group-bot session.
            // Quick Ask sessions carry the member's own identity; active Digital Specialist service runs
            // delegate strictly to the dispatching member's identity (or specialist owner on schedule/webhook).
            const { identity, specialistAllowedItemIds, specialistMemory, specialistMemoryEnabled, member, source, project } =
                await loadBundleAccess(actor.id, specScope, groupSafeOnly, true);
            const business = groupServers(actor, specScope);
            const audienceCtx = (groupSafeOnly || specialistServiceOnly) ? null : await loadAudienceCtx(actor.id);
            if (!groupSafeOnly && !quickAskOnly && !specialistServiceOnly) {
                const rawForce = typeof (req.query as Record<string, unknown> | undefined)?.forceRefreshOAuth === 'string'
                    ? String((req.query as Record<string, unknown>).forceRefreshOAuth).trim()
                    : '';
                const forceServerName = rawForce && rawForce !== '1' && rawForce !== 'true' && SAFE_SLUG_RE.test(rawForce)
                    ? rawForce
                    : undefined;
                const forceFlag = rawForce === '1' || rawForce === 'true' || Boolean(forceServerName);
                await marketplaceStore.ensureAccountMcpOAuthFresh(actor.id, actor.role, {
                    ...(forceServerName ? { serverName: forceServerName } : {}),
                    ...(forceFlag ? { force: true } : {}),
                    identity,
                    audienceCtx,
                    httpDeps: {
                        ...(deps.oauthHttpDeps ?? {}),
                        tokenTimeoutMs: deps.oauthHttpDeps?.tokenTimeoutMs ?? 3_500,
                    },
                }).catch(() => undefined);
            }
            const allowedPersonalPrivateIps = !(groupSafeOnly || quickAskOnly || confidentialOnly || specialistServiceOnly) && deps.resolveAllowedPersonalPrivateIps
                ? await deps.resolveAllowedPersonalPrivateIps(actor.id).catch(() => [])
                : undefined;
            const activeSpecialists = !(groupSafeOnly || quickAskOnly || confidentialOnly || specialistServiceOnly) && deps.listActiveSpecialistsDigest
                ? deps.listActiveSpecialistsDigest(actor.id, actor.role, audienceCtx)
                : undefined;
            const base = marketplaceStore.resolveRuntimeBundle(actor.id, actor.role, identity, {
                ...(groupSafeOnly ? { groupSafeOnly: true, groupSafeTopDeptId: groupTopDept(actor), groupActiveSpecialists: groupSpecialists() } : {}),
                ...(quickAskOnly ? { quickAskOnly: true } : {}),
                ...(confidentialOnly ? { confidentialOnly: true } : {}),
                ...(specialistServiceOnly ? { specialistServiceOnly: true, specialistAllowedItemIds, specialistMemory, specialistMemoryEnabled } : {}),
                ...(audienceCtx ? { audienceContext: audienceCtx } : {}),
                ...(allowedPersonalPrivateIps && allowedPersonalPrivateIps.length > 0 ? { allowedPersonalPrivateIps } : {}),
                ...(activeSpecialists && activeSpecialists.length > 0 ? { activeSpecialists } : {}),
            });
            const runtime = extendRunBundle(base, member, business, source, reservedGroupServers(specScope));
            if (runtime.specialistMemberRun && project) runtime.specialistMemberProject = project;
            return deps.memoryRuntime ? deps.memoryRuntime(runtime) : runtime;
        });

        scope.put('/v1/lmc/marketplace/runtime/local-inventory', { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['device', 'session']);
            const report = parse(LocalInventoryReportSchema, req.body ?? {});
            return marketplaceStore.reportLocalInventory(actor.id, actor.role, report);
        });

        // ── Server-Side Team MCP Streamable HTTP Relay (`serverRelay: true` admin team MCPs) ──
        const MCP_RELAY_BODY_LIMIT = 16 * 1024 * 1024;
        const MCP_RELAY_FORWARDED_CLIENT_HEADERS = [
            'accept',
            'content-type',
            'mcp-session-id',
            'mcp-protocol-version',
            'last-event-id',
        ] as const;
        const MCP_RELAY_FORWARDED_RESPONSE_HEADERS = [
            'content-type',
            'mcp-session-id',
            'cache-control',
            'x-accel-buffering',
        ] as const;

        const handleMcpRelay = async (req: FastifyRequest, reply: import('fastify').FastifyReply) => {
            const actor = await requireAuth(req, ['device', 'session']);
            const { id } = parse(itemParamsSchema, req.params);
            const specScope = specialistServiceScope(actor);
            const group = groupPrincipal(actor);
            const fromGroup = isGroupBotSession(actor) || isGroupRun(specScope);
            if (id === 'lmc' && req.method === 'POST' && deps.relayMemory) {
                if (fromGroup && !group) throw new AccessError(403, 'group_session_forbidden', 'Group unavailable');
                return deps.relayMemory({ userId: actor.id, kind: actor.tokenKind, extras: actor.tokenExtras }, req.body);
            }
            const rpc = req.body as { id?: unknown; method?: string; params?: { name?: string } } | undefined;
            let identity: MarketplaceRuntimeIdentity | null = null;
            let target: ReturnType<typeof marketplaceStore.resolveTeamMcpRelayTarget> = null;
            if (fromGroup) {
                const serverName = marketplaceStore.groupBusinessServers().find(server => server.itemId === id)?.serverName;
                if (!group || !serverName) {
                    throw new AccessError(403, 'group_session_forbidden', '群会话仅可执行已授权的只读业务查询');
                }
                // Group relays are stateless. Handle transport negotiation locally, without
                // refreshing credentials or letting a cancellation reach another speaker's request.
                if (req.method === 'GET') return reply.code(405).header('Allow', 'POST').send();
                if (req.method !== 'POST' || !(await allowsGroupBusinessRead(serverName, req.body))) {
                    throw new AccessError(403, 'group_session_forbidden', '群会话仅可执行已授权的只读业务查询');
                }
                if (rpc?.method === 'notifications/roots/list_changed' || rpc?.method === 'notifications/cancelled') {
                    return reply.code(202).send();
                }
                if (rpc?.method === 'server/discover') {
                    return reply.code(200).send({ jsonrpc: '2.0', id: rpc.id, error: { code: -32601, message: 'Method not found' } });
                }
                for (const accountId of marketplaceStore.groupBusinessAccounts(id, group.speakerId, group.hostId)) {
                    const loaded = await deps.loadAccountIdentity?.(accountId);
                    // A revoked binding is not an invitation to switch to a more privileged principal.
                    if (!loaded || loaded.accountId !== accountId || loaded.dingtalkOffboarded
                        || !deps.allowMemberInheritance?.(accountId)
                        || (accountId === group.speakerId && !deps.isCurrentGroupSpeaker?.(loaded, group.speakerStaffId, group.personalOwnerAccountId))
                        || (accountId === group.hostId && !group.personalOwnerAccountId && loaded.role !== 'admin')) break;
                    identity = { ...loaded, role: 'member' };
                    await marketplaceStore.ensureAccountMcpOAuthFresh(accountId, 'member', {
                        itemId: id, identity, httpDeps: { ...deps.oauthHttpDeps, tokenTimeoutMs: 3500 },
                    }).catch(() => undefined);
                    const current = groupPrincipal(actor);
                    if (!current || current.personalOwnerAccountId !== group.personalOwnerAccountId
                        || current.speakerId !== group.speakerId || current.hostId !== group.hostId
                        || current.speakerStaffId !== group.speakerStaffId || current.conversationId !== group.conversationId) break;
                    if (current.personalOwnerAccountId) {
                        const live = await deps.loadAccountIdentity?.(accountId);
                        if (!live || live.dingtalkOffboarded || live.accountId !== accountId || live.corpId !== loaded.corpId
                            || !deps.isCurrentGroupSpeaker?.(live, current.speakerStaffId, current.personalOwnerAccountId)
                            || !deps.allowMemberInheritance?.(accountId) || groupPrincipal(actor)?.personalOwnerAccountId !== accountId) break;
                    }
                    if (!marketplaceStore.groupBusinessAccounts(id, current.speakerId, current.hostId).includes(accountId)) break;
                    target = marketplaceStore.resolveGroupBusinessTarget(identity, id);
                    if (!target) continue;
                    // A catalog change during DNS or OAuth must not transfer a grant to a different service.
                    if (target.itemId !== id || target.serverName !== serverName
                        || (rpc?.method === 'tools/call' && !isGroupReadTool(target.serverName, rpc.params?.name ?? '', target.relayPolicy))) {
                        throw new AccessError(403, 'group_session_forbidden', '群会话仅可调用服务端确认的只读工具');
                    }
                    break;
                }
            } else {
                identity = await loadRuntimeIdentity(actor.id, specScope, false);
                const caller = eligibleCaller(actor.id, specScope, identity);
                const specialistAllowedItemIds = specScope
                    ? (deps.resolveSpecialistAllowedItemIds?.(specScope.specialistId, specScope.specialistRunId) ?? [])
                    : undefined;
                const audienceCtx = specScope ? null : await loadAudienceCtx(actor.id);
                if (caller) target = marketplaceStore.resolveTeamMcpRelayTarget(caller, 'member', id, identity);
                if (!target && specialistAllowedItemIds?.length && !specialistAllowedItemIds.includes(id)) {
                    throw new AccessError(403, 'specialist_mcp_not_allowed', '该数字专员未被授权访问此服务端转发 MCP');
                }
                if (!target) target = marketplaceStore.resolveTeamMcpRelayTarget(actor.id, actor.role, id, identity, {
                    ...(isQuickAskSession(actor) ? { quickAskOnly: true } : {}),
                    ...(specScope ? { specialistServiceOnly: true, specialistAllowedItemIds } : {}),
                    ...(audienceCtx ? { audienceContext: audienceCtx } : {}),
                });
            }
            if (!target) {
                throw new AccessError(403, 'mcp_relay_unavailable', '该能力未启用、未开启服务端直连或当前账号不满足身份绑定要求');
            }
            const relayActorId = (specScope || group) && identity ? identity.accountId : actor.id;
            const relayActorRole: AccountRole = specScope || group ? 'member' : actor.role;

            const upstreamHeaders: Record<string, string> = {};
            for (const name of MCP_RELAY_FORWARDED_CLIENT_HEADERS) {
                if (group && (name === 'mcp-session-id' || name === 'last-event-id')) continue;
                const raw = req.headers[name];
                const val = Array.isArray(raw) ? raw.join(', ') : raw;
                if (typeof val === 'string' && val.trim().length > 0) {
                    upstreamHeaders[name] = val.trim();
                }
            }
            // Server-authoritative headers (including freshly signed `X-Yulor-Identity`) always override client headers.
            for (const [hk, hv] of Object.entries(target.headers)) {
                upstreamHeaders[hk] = hv;
            }
            // Inject server-authoritative actor, visible-channel & revocation-revision context for Figma Bridge presets.
            if (target.relayPolicy?.enabled === true && target.relayPolicy.preset === 'figma_bridge') {
                for (const key of Object.keys(upstreamHeaders)) {
                    const low = key.toLowerCase();
                    if (
                        low === 'x-yulor-actor-id'
                        || low === 'x-yulor-actor-role'
                        || low === 'x-yulor-visible-channels'
                        || low === 'x-yulor-channel-min-revs'
                    ) {
                        delete upstreamHeaders[key];
                    }
                }
                const visibleSet = new Set<string>();
                for (const rule of target.relayPolicy.resourceRules ?? []) {
                    if (rule.resourceKey) visibleSet.add(rule.resourceKey);
                }
                for (const claim of Object.values(target.personalRelayResources ?? {})) {
                    if (relayActorRole === 'admin' || claim.ownerAccountId === relayActorId) {
                        visibleSet.add(claim.resourceKey);
                    }
                }
                upstreamHeaders['X-Yulor-Actor-Id'] = relayActorId;
                upstreamHeaders['X-Yulor-Actor-Role'] = relayActorRole === 'admin' ? 'admin' : 'member';
                upstreamHeaders['X-Yulor-Visible-Channels'] = [...visibleSet].join(',');
                const minRevPairs = Object.entries(target.relayChannelRevisions ?? {})
                    .filter(([, rev]) => typeof rev === 'number' && Number.isInteger(rev) && rev >= 1)
                    .sort(([a], [b]) => a.localeCompare(b))
                    .map(([ch, rev]) => `${ch}:${rev}`);
                if (minRevPairs.length > 0) {
                    upstreamHeaders['X-Yulor-Channel-Min-Revs'] = minRevPairs.join(',');
                }
            }

            let outboundBody: Buffer | undefined;
            if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined && req.body !== null) {
                if (Buffer.isBuffer(req.body)) {
                    outboundBody = req.body;
                } else if (typeof req.body === 'string') {
                    outboundBody = Buffer.from(req.body, 'utf8');
                } else {
                    outboundBody = Buffer.from(JSON.stringify(req.body), 'utf8');
                    if (!Object.keys(upstreamHeaders).some((k) => k.toLowerCase() === 'content-type')) {
                        upstreamHeaders['content-type'] = 'application/json';
                    }
                }
            }

            // Server-side MCP relay tool & resource ACL gate (e.g. shared Figma account governance).
            if (req.method === 'POST' && target.relayPolicy?.enabled === true) {
                const sessionId = typeof (actor.tokenExtras as { sessionId?: unknown } | undefined)?.sessionId === 'string'
                    ? String((actor.tokenExtras as { sessionId: string }).sessionId)
                    : null;
                const actorDept = identity?.topDeptName ?? identity?.deptPath ?? null;
                const inspection = inspectMcpRelayPostBody(
                    outboundBody,
                    target.relayPolicy,
                    target.personalRelayResources,
                    {
                        accountId: relayActorId,
                        role: relayActorRole,
                        department: actorDept,
                        deptPath: identity?.deptPath ?? null,
                        displayName: identity?.displayName ?? null,
                        sessionId,
                    },
                );
                for (const dec of inspection.auditedDecisions) {
                    mcpRelayAuditStore.append({
                        itemId: target.itemId,
                        serverName: target.serverName,
                        accountId: relayActorId,
                        displayName: identity?.displayName ?? null,
                        department: actorDept,
                        role: relayActorRole,
                        sessionId,
                        toolName: dec.toolName,
                        category: dec.category,
                        resourceKeys: dec.resourceKeys,
                        decision: dec.allowed ? 'allow' : 'deny',
                        reason: dec.reason,
                    });
                }
                if (!inspection.forward) {
                    return reply
                        .code(inspection.httpStatus ?? 200)
                        .header('content-type', 'application/json')
                        .send(inspection.responseBody);
                }
            }

            const MCP_RELAY_NON_SSE_DEADLINE_MS = 45_000;
            const MCP_RELAY_SSE_IDLE_MS = 5 * 60_000;
            const MCP_RELAY_SSE_HARD_MAX_MS = 60 * 60_000;
            const abortController = new AbortController();
            const onClientAborted = () => {
                if (!abortController.signal.aborted) abortController.abort();
            };
            const onReplyClosed = () => {
                if (!reply.raw.writableEnded && !abortController.signal.aborted) {
                    abortController.abort();
                }
            };
            req.raw.once('aborted', onClientAborted);
            reply.raw.once('close', onReplyClosed);

            const startedAt = Date.now();
            try {
                const upstreamRes = await pinnedHttpStreamRequest(target.url, {
                    method: req.method,
                    headers: upstreamHeaders,
                    body: outboundBody,
                    tlsPinSha256: target.tlsPinSha256,
                    timeoutMs: MCP_RELAY_NON_SSE_DEADLINE_MS,
                    signal: abortController.signal,
                });

                if (fromGroup && rpc?.method === 'tools/list') {
                    try {
                        const result = await readGroupToolList(upstreamRes, target.serverName, target.relayPolicy,
                            rpc.id, MCP_RELAY_BODY_LIMIT, MCP_RELAY_NON_SSE_DEADLINE_MS);
                        return reply.code(upstreamRes.status).header('cache-control', 'no-store').send(result);
                    } finally {
                        req.raw.off('aborted', onClientAborted);
                        reply.raw.off('close', onReplyClosed);
                    }
                }

                const contentType = String(upstreamRes.headers['content-type'] ?? '').toLowerCase();
                const isSse = contentType.includes('text/event-stream');
                const outHeaders: Record<string, string> = {};
                for (const name of MCP_RELAY_FORWARDED_RESPONSE_HEADERS) {
                    if (group && name === 'mcp-session-id') continue;
                    const val = upstreamRes.headers[name];
                    if (typeof val === 'string') outHeaders[name] = val;
                    else if (Array.isArray(val) && val.length > 0) outHeaders[name] = val.join(', ');
                }
                if (isSse) {
                    if (!outHeaders['cache-control']) outHeaders['cache-control'] = 'no-cache';
                    outHeaders['x-accel-buffering'] = 'no';
                }

                if (abortController.signal.aborted || reply.raw.destroyed) {
                    upstreamRes.abort();
                    req.raw.off('aborted', onClientAborted);
                    reply.raw.off('close', onReplyClosed);
                    return;
                }

                reply.hijack();
                reply.raw.writeHead(upstreamRes.status, outHeaders);
                if (typeof reply.raw.flushHeaders === 'function') {
                    reply.raw.flushHeaders();
                }

                await new Promise<void>((resolveStream) => {
                    let finished = false;
                    let totalBytes = 0;
                    const terminate = () => {
                        upstreamRes.abort();
                        if (!reply.raw.writableEnded) reply.raw.destroy();
                        finish();
                    };
                    const hardTimer = setTimeout(
                        terminate,
                        isSse
                            ? MCP_RELAY_SSE_HARD_MAX_MS
                            : Math.max(100, MCP_RELAY_NON_SSE_DEADLINE_MS - (Date.now() - startedAt)),
                    );
                    let idleTimer: ReturnType<typeof setTimeout> | null = isSse
                        ? setTimeout(terminate, MCP_RELAY_SSE_IDLE_MS)
                        : null;
                    const bumpIdle = () => {
                        if (!isSse || finished) return;
                        if (idleTimer) clearTimeout(idleTimer);
                        idleTimer = setTimeout(terminate, MCP_RELAY_SSE_IDLE_MS);
                    };

                    const finish = () => {
                        if (finished) return;
                        finished = true;
                        clearTimeout(hardTimer);
                        if (idleTimer) clearTimeout(idleTimer);
                        abortController.signal.removeEventListener('abort', onAbortMidStream);
                        req.raw.off('aborted', onClientAborted);
                        reply.raw.off('close', onReplyClosed);
                        resolveStream();
                    };

                    const onAbortMidStream = () => {
                        terminate();
                    };
                    if (abortController.signal.aborted) {
                        onAbortMidStream();
                        return;
                    }
                    abortController.signal.addEventListener('abort', onAbortMidStream, { once: true });

                    upstreamRes.stream.on('data', (chunk: Buffer | string) => {
                        if (finished) return;
                        bumpIdle();
                        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                        if (!isSse) {
                            totalBytes += buf.length;
                            if (totalBytes > MCP_RELAY_BODY_LIMIT) {
                                upstreamRes.abort();
                                if (!reply.raw.writableEnded) reply.raw.destroy();
                                finish();
                                return;
                            }
                        }
                        if (!reply.raw.destroyed && !reply.raw.writableEnded) {
                            const ok = reply.raw.write(buf);
                            if (!ok) {
                                upstreamRes.stream.pause();
                                reply.raw.once('drain', () => {
                                    if (!finished && !upstreamRes.stream.destroyed) {
                                        upstreamRes.stream.resume();
                                    }
                                });
                            }
                        }
                    });
                    upstreamRes.stream.once('end', () => {
                        if (!reply.raw.writableEnded && !reply.raw.destroyed) {
                            reply.raw.end();
                        }
                        finish();
                    });
                    upstreamRes.stream.once('error', () => {
                        if (!reply.raw.writableEnded && !reply.raw.destroyed) {
                            reply.raw.destroy();
                        }
                        finish();
                    });
                    upstreamRes.stream.once('close', finish);
                });
                return;
            } catch (err) {
                req.raw.off('aborted', onClientAborted);
                reply.raw.off('close', onReplyClosed);
                if (abortController.signal.aborted || reply.raw.destroyed) {
                    return;
                }
                if (err instanceof PinnedHttpError) {
                    if (err.code === 'tls_pin_mismatch') {
                        return reply.code(502).send({ error: 'tls_pin_mismatch', message: '上游内网证书指纹校验失败' });
                    }
                    if (err.code === 'tls_pin_requires_https') {
                        return reply.code(502).send({ error: 'tls_pin_requires_https', message: '配置 TLS 证书指纹时必须使用 HTTPS 上游地址' });
                    }
                    if (err.code === 'timeout') {
                        return reply.code(504).send({ error: 'upstream_mcp_timeout', message: '上游 MCP 响应超时' });
                    }
                    if (err.code === 'response_too_large') {
                        return reply.code(502).send({ error: 'upstream_mcp_response_too_large', message: '上游 MCP 响应超过大小限制' });
                    }
                }
                return reply.code(502).send({ error: 'upstream_mcp_unreachable', message: '无法连接上游 MCP 服务' });
            }
        };

        scope.post('/v1/lmc/marketplace/mcp-relay/:id', { bodyLimit: MCP_RELAY_BODY_LIMIT }, handleMcpRelay);
        scope.get('/v1/lmc/marketplace/mcp-relay/:id', handleMcpRelay);
        scope.delete('/v1/lmc/marketplace/mcp-relay/:id', handleMcpRelay);

        // ── Shared-Account MCP Relay Personal Subprojects & Write Audit Ledger ──
        const relayResourceClaimBodySchema = z.object({
            resourceKey: z.string().trim().min(1).max(512),
            label: z.string().trim().max(80).optional(),
        }).strict();

        const relayResourceDeleteParamsSchema = z.object({
            id: z.string().regex(/^[a-z0-9][a-z0-9._-]{0,63}$/i),
            resourceKey: z.string().trim().min(1).max(160),
        }).strict();

        const relayAuditQuerySchema = z.object({
            itemId: z.string().trim().max(80).optional(),
            accountId: z.string().trim().max(128).optional(),
            decision: z.enum(['allow', 'deny']).optional(),
            limit: z.coerce.number().int().min(1).max(200).optional(),
        }).strict();

        scope.get('/v1/lmc/marketplace/items/:id/relay-resources', async (req) => {
            const actor = await requireAuth(req, ['web']);
            const { id } = parse(itemParamsSchema, req.params);
            const audienceCtx = await loadAudienceCtx(actor.id);
            return {
                ok: true,
                ...marketplaceStore.listRelayResources(id, actor.id, actor.role, audienceCtx),
            };
        });

        scope.post('/v1/lmc/marketplace/items/:id/relay-resources', async (req) => {
            const actor = await requireAuth(req, ['web']);
            const { id } = parse(itemParamsSchema, req.params);
            const body = parse(relayResourceClaimBodySchema, req.body ?? {});
            const audienceCtx = await loadAudienceCtx(actor.id);
            let ownerName = actor.id;
            if (deps.loadAccountIdentity) {
                try {
                    const ident = await deps.loadAccountIdentity(actor.id);
                    if (ident?.displayName) ownerName = ident.displayName;
                } catch {}
            }
            const claim = marketplaceStore.claimPersonalRelayResource(
                id,
                actor.id,
                ownerName,
                actor.role,
                body.resourceKey,
                body.label,
                audienceCtx,
            );
            return { ok: true, claim };
        });

        const callBridgeInternalJson = async (
            bridgeCtx: ReturnType<typeof marketplaceStore.resolveBridgeAdminRuntime>,
            internalPath: string,
            method: 'GET' | 'POST' = 'GET',
            timeoutMs = 5_000,
            payload?: unknown,
        ): Promise<{ status: number; data: unknown }> => {
            if (!bridgeCtx.bridgeSecret) {
                throw new AccessError(400, 'bridge_secret_not_configured', `管理员尚未在请求头 ${bridgeCtx.secretHeaderName} 中配置 Bridge 密钥`);
            }
            const targetUrl = resolveBridgeInternalUrl(bridgeCtx.mcpUrl, internalPath);
            const bodyBuf = payload !== undefined ? Buffer.from(JSON.stringify(payload), 'utf8') : undefined;
            const res = await pinnedHttpStreamRequest(targetUrl, {
                method,
                headers: {
                    accept: 'application/json',
                    ...(bodyBuf ? { 'content-type': 'application/json' } : {}),
                    [bridgeCtx.secretHeaderName]: bridgeCtx.bridgeSecret,
                },
                ...(bodyBuf ? { body: bodyBuf } : {}),
                tlsPinSha256: bridgeCtx.tlsPinSha256,
                timeoutMs,
            });
            const MAX_INTERNAL_BYTES = 2 * 1024 * 1024;
            const chunks: Buffer[] = [];
            let total = 0;
            await new Promise<void>((resolve, reject) => {
                let settled = false;
                const done = (err?: Error) => {
                    if (settled) return;
                    settled = true;
                    clearTimeout(bodyTimer);
                    if (err) reject(err);
                    else resolve();
                };
                const bodyTimer = setTimeout(() => {
                    res.abort();
                    done(new Error('bridge_body_timeout'));
                }, timeoutMs);
                res.stream.on('data', (chunk: Buffer | string) => {
                    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                    total += buf.length;
                    if (total > MAX_INTERNAL_BYTES) {
                        res.abort();
                        done(new Error('bridge_response_too_large'));
                        return;
                    }
                    chunks.push(buf);
                });
                res.stream.once('end', () => done());
                res.stream.once('error', (err) => done(err instanceof Error ? err : new Error(String(err))));
                res.stream.once('close', () => done());
            });
            const text = Buffer.concat(chunks).toString('utf8');
            let data: unknown = null;
            try {
                data = text ? JSON.parse(text) : null;
            } catch {
                data = null;
            }
            return { status: res.status, data };
        };

        const syncedBridgeRevDigestByItem = new Map<string, string>();

        const computeChannelRevisionsDigest = (revisions: Record<string, number>): string =>
            Object.entries(revisions)
                .filter(([, rev]) => typeof rev === 'number' && Number.isInteger(rev) && rev >= 1)
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([ch, rev]) => `${ch}:${rev}`)
                .join(',');

        const syncBridgeRevocationsIfNeeded = async (
            bridgeCtx: ReturnType<typeof marketplaceStore.resolveBridgeAdminRuntime>,
            force = false,
        ): Promise<boolean> => {
            if (!bridgeCtx.bridgeSecret) return false;
            const digest = computeChannelRevisionsDigest(bridgeCtx.channelRevisions);
            if (!force && !digest) return true;
            if (!force && syncedBridgeRevDigestByItem.get(bridgeCtx.itemId) === digest) return true;
            const minChannelRev: Record<string, number> = {};
            for (const [ch, rev] of Object.entries(bridgeCtx.channelRevisions)) {
                if (typeof rev === 'number' && Number.isInteger(rev) && rev >= 1) {
                    minChannelRev[ch] = rev;
                }
            }
            try {
                const res = await callBridgeInternalJson(
                    bridgeCtx,
                    '/internal/revocations/sync',
                    'POST',
                    3_000,
                    { authoritative: true, minChannelRev },
                );
                if (res.status >= 200 && res.status < 300) {
                    syncedBridgeRevDigestByItem.set(bridgeCtx.itemId, digest);
                    return true;
                }
                syncedBridgeRevDigestByItem.delete(bridgeCtx.itemId);
                return false;
            } catch {
                syncedBridgeRevDigestByItem.delete(bridgeCtx.itemId);
                return false;
            }
        };

        const bestEffortDisconnectBridgeChannels = async (
            itemId: string,
            actorId: string,
            actorRole: AccountRole,
            channels: readonly string[],
            audienceCtx?: AccountAudienceContext | null,
        ) => {
            const validChannels = channels.filter((ch) => isValidFigmaBridgeChannel(ch));
            if (validChannels.length === 0) return;
            syncedBridgeRevDigestByItem.delete(itemId);
            try {
                const bridgeCtx = marketplaceStore.resolveBridgeAdminRuntime(itemId, actorId, actorRole, audienceCtx);
                if (!bridgeCtx.bridgeSecret) return;
                const settled = await Promise.allSettled(
                    validChannels.map((ch) => {
                        const minRev = bridgeCtx.channelRevisions[ch];
                        return callBridgeInternalJson(
                            bridgeCtx,
                            `/internal/channels/${encodeURIComponent(ch)}/disconnect`,
                            'POST',
                            3_000,
                            typeof minRev === 'number' && minRev >= 1 ? { minRev } : undefined,
                        );
                    }),
                );
                const allOk = settled.every((r) => r.status === 'fulfilled' && r.value.status >= 200 && r.value.status < 300);
                if (allOk) {
                    await syncBridgeRevocationsIfNeeded(bridgeCtx, false);
                }
            } catch {
                // Bridge offline: cleared synced digest ensures the next Bridge call reconciles all revocations automatically.
            }
        };

        scope.delete('/v1/lmc/marketplace/items/:id/relay-resources/:resourceKey', async (req) => {
            const actor = await requireAuth(req, ['web']);
            const { id, resourceKey } = parse(relayResourceDeleteParamsSchema, req.params);
            const audienceCtx = await loadAudienceCtx(actor.id);
            const removed = marketplaceStore.releasePersonalRelayResource(id, actor.id, actor.role, resourceKey, audienceCtx);
            if (removed) {
                await bestEffortDisconnectBridgeChannels(id, actor.id, actor.role, [resourceKey], audienceCtx);
            }
            return { ok: true, removed };
        });

        scope.put('/v1/lmc/marketplace/admin/items/:id/relay-policy', { bodyLimit: 128 * 1024 }, async (req) => {
            const actor = await requireMarketplaceWebAdmin(req);
            const { id } = parse(itemParamsSchema, req.params);
            const nextPolicy = parse(McpRelayPolicySchema, req.body ?? {});
            const result = marketplaceStore.updateAdminRelayPolicy(id, nextPolicy, actor.role);
            const audienceCtx = await loadAudienceCtx(actor.id);
            if (result.evictedPersonalKeys.length > 0) {
                await bestEffortDisconnectBridgeChannels(id, actor.id, actor.role, result.evictedPersonalKeys, audienceCtx);
            }
            await deps.onAdminMutation?.({
                actorId: actor.id,
                action: 'marketplace.relay_policy.update',
                detail: {
                    itemId: id,
                    enabled: result.policy.enabled,
                    preset: result.policy.preset,
                    rulesCount: result.policy.resourceRules.length,
                    allowMemberPersonalResources: result.policy.allowMemberPersonalResources,
                    evictedPersonalKeys: result.evictedPersonalKeys,
                },
            });
            return {
                ok: true,
                evictedPersonalKeys: result.evictedPersonalKeys,
                ...marketplaceStore.listRelayResources(id, actor.id, actor.role, audienceCtx),
            };
        });

        const memberBridgeTokenBodySchema = z.object({
            channel: z.string().trim().min(2).max(64).optional(),
            label: z.string().trim().max(80).optional(),
            ttlDays: z.number().int().min(1).max(180).default(30),
        }).strict();

        const adminBridgeTokenBodySchema = z.object({
            channel: z.string().trim().min(2).max(64),
            readReplica: z.boolean().default(false),
            label: z.string().trim().max(80).optional(),
            ttlDays: z.number().int().min(1).max(365).default(90),
        }).strict();

        scope.post('/v1/lmc/marketplace/items/:id/bridge-token', { bodyLimit: 8 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web']);
            const { id } = parse(itemParamsSchema, req.params);
            const body = parse(memberBridgeTokenBodySchema, req.body ?? {});
            const audienceCtx = await loadAudienceCtx(actor.id);
            const bridgeCtx = marketplaceStore.resolveBridgeAdminRuntime(id, actor.id, actor.role, audienceCtx);
            if (!bridgeCtx.bridgeSecret || bridgeCtx.bridgeSecret.length < 16) {
                throw new AccessError(400, 'bridge_secret_not_configured', `管理员尚未在请求头 ${bridgeCtx.secretHeaderName} 中配置至少 16 位的 Bridge 通信密钥`);
            }
            if (actor.role !== 'admin' && bridgeCtx.policy.allowMemberPersonalResources !== true) {
                throw new AccessError(403, 'personal_resources_disabled', '管理员未开启个人 Figma 频道自服务登记');
            }
            const channel = body.channel
                ? body.channel.trim()
                : derivePersonalBridgeChannel(actor.id, body.label);
            if (!isValidFigmaBridgeChannel(channel)) {
                throw new AccessError(400, 'invalid_channel', '频道 ID 仅支持字母、数字、点、下划线和连字符（2–64 位）');
            }
            const existingClaim = bridgeCtx.personalClaims[channel];
            if (existingClaim && existingClaim.ownerAccountId !== actor.id) {
                throw new AccessError(409, 'resource_already_claimed', '该频道已被其他成员登记');
            }
            let ownerName = actor.id;
            if (deps.loadAccountIdentity) {
                try {
                    const ident = await deps.loadAccountIdentity(actor.id);
                    if (ident?.displayName) ownerName = ident.displayName;
                } catch {}
            }
            const claim = marketplaceStore.claimPersonalRelayResource(
                id,
                actor.id,
                ownerName,
                actor.role,
                channel,
                body.label || channel,
                audienceCtx,
            );
            const signed = signFigmaBridgePluginToken(bridgeCtx.bridgeSecret, {
                channel: claim.resourceKey,
                kind: 'personal',
                ownerAccountId: claim.ownerAccountId,
                label: claim.label,
                readReplica: false,
                rev: bridgeCtx.channelRevisions[claim.resourceKey] ?? 0,
                ttlSeconds: body.ttlDays * 24 * 60 * 60,
            });
            await syncBridgeRevocationsIfNeeded(bridgeCtx, true);
            return {
                ok: true,
                channel: signed.channel,
                kind: signed.kind,
                readReplica: signed.readReplica,
                token: signed.token,
                wsPublicUrl: bridgeCtx.wsPublicUrl,
                expiresAt: signed.exp ? signed.exp * 1000 : null,
                claim,
            };
        });

        scope.post('/v1/lmc/marketplace/admin/items/:id/bridge-token', { bodyLimit: 8 * 1024 }, async (req) => {
            const actor = await requireMarketplaceWebAdmin(req);
            const { id } = parse(itemParamsSchema, req.params);
            const body = parse(adminBridgeTokenBodySchema, req.body ?? {});
            const audienceCtx = await loadAudienceCtx(actor.id);
            const bridgeCtx = marketplaceStore.resolveBridgeAdminRuntime(id, actor.id, actor.role, audienceCtx);
            if (!bridgeCtx.bridgeSecret || bridgeCtx.bridgeSecret.length < 16) {
                throw new AccessError(400, 'bridge_secret_not_configured', `管理员尚未在请求头 ${bridgeCtx.secretHeaderName} 中配置至少 16 位的 Bridge 通信密钥`);
            }
            const rule = (bridgeCtx.policy.resourceRules ?? []).find((r) => r.resourceKey === body.channel);
            if (!rule) {
                throw new AccessError(404, 'protected_rule_not_found', `受保护频道 ${body.channel} 尚未在权限规则中配置，请先保存规则后再签发插件口令`);
            }
            const signed = signFigmaBridgePluginToken(bridgeCtx.bridgeSecret, {
                channel: rule.resourceKey,
                kind: 'protected',
                label: body.label || rule.label || rule.resourceKey,
                readReplica: body.readReplica,
                rev: bridgeCtx.channelRevisions[rule.resourceKey] ?? 0,
                ttlSeconds: body.ttlDays * 24 * 60 * 60,
            });
            await syncBridgeRevocationsIfNeeded(bridgeCtx, true);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                action: 'marketplace.bridge_token.mint_protected',
                detail: {
                    itemId: id,
                    channel: signed.channel,
                    readReplica: signed.readReplica,
                    ttlDays: body.ttlDays,
                },
            });
            return {
                ok: true,
                channel: signed.channel,
                kind: signed.kind,
                readReplica: signed.readReplica,
                token: signed.token,
                wsPublicUrl: bridgeCtx.wsPublicUrl,
                expiresAt: signed.exp ? signed.exp * 1000 : null,
            };
        });

        scope.get('/v1/lmc/marketplace/items/:id/bridge-channels', async (req) => {
            const actor = await requireAuth(req, ['web']);
            const { id } = parse(itemParamsSchema, req.params);
            const audienceCtx = await loadAudienceCtx(actor.id);
            const bridgeCtx = marketplaceStore.resolveBridgeAdminRuntime(id, actor.id, actor.role, audienceCtx);
            if (!bridgeCtx.bridgeSecret) {
                return {
                    ok: true,
                    bridgeOnline: false,
                    error: 'bridge_secret_not_configured',
                    wsPublicUrl: bridgeCtx.wsPublicUrl,
                    channels: [],
                };
            }
            try {
                await syncBridgeRevocationsIfNeeded(bridgeCtx);
                const res = await callBridgeInternalJson(bridgeCtx, '/internal/channels', 'GET', 5_000);
                if (res.status >= 200 && res.status < 300 && res.data && typeof res.data === 'object' && (res.data as { revocationStoreDegraded?: unknown }).revocationStoreDegraded === true) {
                    await syncBridgeRevocationsIfNeeded(bridgeCtx, true);
                }
                if (res.status < 200 || res.status >= 300 || !res.data || typeof res.data !== 'object') {
                    return {
                        ok: true,
                        bridgeOnline: false,
                        error: `bridge_http_${res.status}`,
                        wsPublicUrl: bridgeCtx.wsPublicUrl,
                        channels: [],
                    };
                }
                const rawChannels = Array.isArray((res.data as { channels?: unknown[] }).channels)
                    ? ((res.data as { channels: Record<string, unknown>[] }).channels)
                    : [];
                const filtered = rawChannels
                    .filter((ch) => {
                        if (!ch || typeof ch !== 'object') return false;
                        if (actor.role === 'admin') return true;
                        if (ch.kind === 'protected') return true;
                        const chId = String(ch.id ?? '');
                        return ch.kind === 'personal'
                            && ch.ownerAccountId === actor.id
                            && bridgeCtx.personalClaims[chId]?.ownerAccountId === actor.id;
                    })
                    .map((ch) => ({
                        id: String(ch.id ?? ''),
                        kind: ch.kind === 'protected' ? 'protected' as const : 'personal' as const,
                        label: typeof ch.label === 'string' ? ch.label : '',
                        documentName: typeof ch.documentName === 'string' ? ch.documentName : '',
                        connected: ch.connected === true,
                        writable: ch.writable === true,
                        primaryCount: typeof ch.primaryCount === 'number' ? ch.primaryCount : 0,
                        replicaCount: typeof ch.replicaCount === 'number' ? ch.replicaCount : 0,
                        totalClients: typeof ch.totalClients === 'number' ? ch.totalClients : 0,
                        inFlight: typeof ch.inFlight === 'number' ? ch.inFlight : 0,
                        writeQueueDepth: typeof ch.writeQueueDepth === 'number' ? ch.writeQueueDepth : 0,
                        readCount: typeof ch.readCount === 'number' ? ch.readCount : 0,
                        writeCount: typeof ch.writeCount === 'number' ? ch.writeCount : 0,
                        cacheHits: typeof ch.cacheHits === 'number' ? ch.cacheHits : 0,
                        lastActiveAt: typeof ch.lastActiveAt === 'number' ? ch.lastActiveAt : null,
                        ...(actor.role === 'admin' && typeof ch.ownerAccountId === 'string'
                            ? { ownerAccountId: ch.ownerAccountId }
                            : {}),
                    }));
                return {
                    ok: true,
                    bridgeOnline: true,
                    wsPublicUrl: bridgeCtx.wsPublicUrl,
                    channels: filtered,
                };
            } catch {
                return {
                    ok: true,
                    bridgeOnline: false,
                    error: 'bridge_unreachable',
                    wsPublicUrl: bridgeCtx.wsPublicUrl,
                    channels: [],
                };
            }
        });

        scope.get('/v1/lmc/marketplace/items/:id/bridge-plugin.zip', async (req, reply) => {
            const actor = await requireAuth(req, ['web']);
            const { id } = parse(itemParamsSchema, req.params);
            const audienceCtx = await loadAudienceCtx(actor.id);
            const bridgeCtx = marketplaceStore.resolveBridgeAdminRuntime(id, actor.id, actor.role, audienceCtx);
            if (!bridgeCtx.wsPublicUrl) {
                throw new AccessError(400, 'bridge_ws_url_not_configured', '管理员尚未配置插件 WebSocket 公网/内网接入地址（wsPublicUrl）');
            }
            const zipBuf = buildCustomizedFigmaPluginZip(bridgeCtx.wsPublicUrl, bridgeCtx.itemName);
            return reply
                .code(200)
                .header('content-type', 'application/zip')
                .header('content-disposition', 'attachment; filename="yulor-figma-bridge-plugin.zip"')
                .header('cache-control', 'private, no-store')
                .header('x-content-type-options', 'nosniff')
                .send(zipBuf);
        });

        scope.get('/v1/lmc/marketplace/admin/relay-audit', async (req) => {
            await requireMarketplaceWebAdmin(req);
            const query = parse(relayAuditQuerySchema, req.query ?? {});
            return {
                ok: true,
                entries: mcpRelayAuditStore.list(query),
            };
        });
    });
}
