import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError, canManageTeamCapabilities, type AccountRole } from '../access/policy';
import { parseRuntimeScope } from '../access/runtimeScope';
import { marketplaceStore } from './store';
import type { MarketplaceRuntimeIdentity } from './identityToken';
import { probeMarketplaceMcpItem } from './probe';
import {
    buildPromptSuggestions,
    optimizePrompt,
    PromptOptimizeInputSchema,
} from './promptHelper';
import {
    AdminAudiencePatchSchema,
    AdminPolicyPatchSchema,
    AiPersonalizationPatchSchema,
    CapabilityRollbackInputSchema,
    CommunityLikeInputSchema,
    CommunityReviewInputSchema,
    CommunityShareInputSchema,
    CustomItemInputSchema,
    CustomItemPatchSchema,
    ItemInvokeInputSchema,
    LocalInventoryReportSchema,
    ManagedItemOverridePatchSchema,
    ManagedSecretUpsertSchema,
    SAFE_ACCOUNT_ID_RE,
    SAFE_ITEM_ID_RE,
    SAFE_SECRET_KEY_RE,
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
    onAdminMutation?: (input: {
        actorId: string;
        targetAccountId?: string;
        action: string;
        detail?: Record<string, unknown>;
    }) => Promise<void> | void;
}

const itemParamsSchema = z.object({ id: z.string().regex(SAFE_ITEM_ID_RE) }).strict();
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
            if (req.headers.origin && req.headers.origin !== deps.origin) {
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
                    throw new AccessError(403, 'admin_required', '宿主机桌面控制仅限管理员授权');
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

        scope.get('/v1/lmc/marketplace/revisions', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const groupSafeOnly = isGroupBotSession(actor);
            let identity: MarketplaceRuntimeIdentity | null = null;
            if (!groupSafeOnly && deps.loadAccountIdentity) {
                try {
                    identity = await deps.loadAccountIdentity(actor.id);
                } catch {
                    identity = null;
                }
            }
            const audienceCtx = groupSafeOnly ? null : await loadAudienceCtx(actor.id);
            return marketplaceStore.getRevisions(actor.id, actor.role, identity, {
                ...(groupSafeOnly ? { groupSafeOnly: true } : {}),
                ...(audienceCtx ? { audienceContext: audienceCtx } : {}),
            });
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
            const target = marketplaceStore.resolveMcpItemForProbe(actor.id, actor.role, id, identity, audienceCtx);
            return probeMarketplaceMcpItem(target);
        });

        scope.post('/v1/lmc/marketplace/custom', { bodyLimit: 512 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const input = parse(CustomItemInputSchema, req.body);
            const actorName = await loadActorName(actor.id);
            const item = marketplaceStore.createPersonalItem(actor.id, input, actor.role, { actorName });
            return { item };
        });

        scope.patch('/v1/lmc/marketplace/custom/:id', { bodyLimit: 512 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const { id } = parse(itemParamsSchema, req.params);
            const patch = parse(CustomItemPatchSchema, req.body ?? {});
            const actorName = await loadActorName(actor.id);
            const item = marketplaceStore.updatePersonalItem(actor.id, id, patch, actor.role, { actorName });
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
            return marketplaceStore.rollbackPersonalItem(actor.id, id, targetVersion, actor.role, { changeNote, actorName });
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
            const item = marketplaceStore.shareCustomItem(actor.id, actor.role, id, shared, author ?? { name: '' });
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

        scope.post('/v1/lmc/marketplace/admin/community/:id/review', { bodyLimit: 4096 }, async (req) => {
            const actor = await requireMarketplaceWebManager(req);
            const { id } = parse(itemParamsSchema, req.params);
            const { action, reason } = parse(CommunityReviewInputSchema, req.body);
            const result = marketplaceStore.reviewCommunityItem(actor.id, id, action, reason);
            await deps.onAdminMutation?.({
                actorId: actor.id,
                targetAccountId: result.item.authorAccountId,
                action: `marketplace.community.${action}`,
                detail: { sharedItemId: id, status: result.item.status },
            });
            return result;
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
            let identity: MarketplaceRuntimeIdentity | null = null;
            // Never load or mint a signed host/admin `${yulor:identityToken}` for a public group-bot session.
            if (!groupSafeOnly && deps.loadAccountIdentity) {
                try {
                    identity = await deps.loadAccountIdentity(actor.id);
                } catch {
                    identity = null;
                }
            }
            const audienceCtx = groupSafeOnly ? null : await loadAudienceCtx(actor.id);
            return marketplaceStore.resolveRuntimeBundle(actor.id, actor.role, identity, {
                ...(groupSafeOnly ? { groupSafeOnly: true } : {}),
                ...(audienceCtx ? { audienceContext: audienceCtx } : {}),
            });
        });

        scope.put('/v1/lmc/marketplace/runtime/local-inventory', { bodyLimit: 8 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['device', 'session']);
            const report = parse(LocalInventoryReportSchema, req.body ?? {});
            return marketplaceStore.reportLocalInventory(actor.id, actor.role, report);
        });
    });
}
