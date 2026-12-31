import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError, type AccountRole } from '../access/policy';
import type { MarketplaceRuntimeIdentity } from '../marketplace/identityToken';
import { readSessionCookies } from '../sessionCookies';
import {
    createResourceHubClient,
    ResourceHubClientError,
    type PinnedRequestImpl,
    type ResourceHubRemoteRecord,
} from './client';
import { isNativeResourceHubEnabled, readResourceHubConfig, type ResolvedResourceHubConfig } from './config';
import {
    checkInternalAppTargetAuthorization,
    registerIsolatedAppsRoutes,
    validateInternalAppUpstreamUrl,
} from './isolatedAppsOrigin';
import { MAX_NATIVE_BUNDLE_ZIP_BYTES } from './nativeBundleAssets';
import { isWellFormedUtf16, MAX_NATIVE_HTML_BYTES, saveNativeHtmlAsset } from './nativeHtmlAssets';
import {
    createPendingBundleUploadStore,
    mapSimpleScopesToPermissions,
    normalizeSafeHttpUrl,
    registerNativeResourceHubRoutes,
    toViewerContext,
    type NativeActiveMember,
    type PendingBundleUpload,
} from './nativeRoutes';
import { NativeResourceKindSchema, nativeResourceHubStore, setConfiguredAppsOriginForProjection } from './nativeStore';
import {
    makePublicationId,
    normalizeTargetFilename,
    resourceHubStore,
    type ResourceHubPublication,
} from './store';

export interface ResourceHubActor {
    id: string;
    role: AccountRole;
    enabled: boolean;
    approvalPending?: boolean;
    displayName: string;
    executiveBriefing?: boolean;
    resourceHubAdmin?: boolean;
    tokenKind: string;
    sessionId?: string | null;
    isGroupBot?: boolean;
    isQuickAsk?: boolean;
}

export interface ResourceHubRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    loadActor: (accountId: string, tokenKind: string, extras?: unknown) => Promise<ResourceHubActor | null>;
    loadAccountIdentity: (accountId: string) => Promise<MarketplaceRuntimeIdentity | null>;
    verifySessionOwner: (accountId: string, sessionId: string) => Promise<boolean>;
    readConfig?: () => ResolvedResourceHubConfig | null;
    nativeEnabled?: () => boolean;
    listActiveMembers?: () => Promise<NativeActiveMember[]>;
    onExecutiveFollowUp?: (input: {
        fromAccountId: string;
        fromDisplayName: string;
        toAccountId: string;
        resourceId: string;
        resourceName: string;
        resourceUrl: string;
        note: string;
        notifyDingtalk: boolean;
    }) => Promise<{ inboxDelivered: boolean; dingtalkDelivered: boolean }>;
    onTopicItemAdded?: (input: {
        actorAccountId: string;
        actorDisplayName: string;
        topicId: string;
        topicName: string;
        resourceId: string;
        resourceName: string;
        subscriberAccountIds: string[];
    }) => Promise<void> | void;
    onResourcePendingReview?: (input: {
        resourceId: string;
        resourceName: string;
        project: string;
        type: string;
        authorAccountId: string;
        authorName: string;
        summary: string;
        versionLabel?: string;
        editRevision?: string;
        superseded?: boolean;
        reviewerAccountIds: string[];
    }) => Promise<void> | void;
    onResourceReviewed?: (input: {
        resourceId: string;
        resourceName: string;
        authorAccountId: string;
        decision: 'approve' | 'reject' | 'withdrawn';
        reviewerAccountId: string;
        reviewerDisplayName: string;
        note?: string;
        via: 'web' | 'dingtalk_card';
    }) => Promise<void> | void;
    onResourceComment?: (input: {
        resourceId: string;
        resourceName: string;
        commentId: string;
        authorAccountId: string;
        authorDisplayName: string;
        body: string;
        mentionAccountIds: string[];
        recipientAccountIds: string[];
        notifyDingtalk: boolean;
    }) => Promise<void> | void;
    appsOrigin?: string;
    allowLoopbackUpstream?: boolean;
    internalAppAllowedHosts?: string;
    requestImpl?: PinnedRequestImpl;
    readSecret?: (serverName: string) => string;
    store?: typeof resourceHubStore;
    nativeStore?: typeof nativeResourceHubStore;
    now?: () => number;
    onAutoSyncConflict?: (input: {
        accountId: string;
        sessionId: string;
        publicationId: string;
        resourceName: string;
        resourceUrl: string;
    }) => Promise<void> | void;
}

const MAX_UPLOAD_BODY_LIMIT = 15 * 1024 * 1024;
const MAX_CONCURRENT_GLOBAL = 6;
const MAX_CONCURRENT_PER_ACCOUNT = 2;
const IDEMPOTENCY_TTL_MS = 10 * 60_000;
const ACCESS_ENUM = z.enum(['', '是', '否']);
const SAFE_HTML_FILENAME_RE = /^[^\\/\x00-\x1f]{1,150}\.html?$/i;

const CheckDuplicatesBodySchema = z.object({
    sessionId: z.string().trim().min(1).max(191).optional(),
    name: z.string().trim().max(120).optional(),
    url: z.string().trim().max(2048).optional(),
    filename: z.string().trim().max(180).optional(),
}).strict();

const PublishBodySchema = z.object({
    requestId: z.string().trim().min(8).max(128).optional(),
    sessionId: z.string().trim().min(1).max(191),
    messageId: z.string().trim().min(1).max(191),
    kind: z.enum(['hosted_html', 'link']),
    name: z.string().trim().min(1).max(60),
    project: z.string().trim().min(1).max(40),
    type: z.string().trim().min(1).max(40),
    description: z.string().trim().max(250).default(''),
    background: z.string().trim().max(600).optional(),
    conclusion: z.string().trim().max(600).optional(),
    submittedToExecutive: z.boolean().optional(),
    url: z.string().trim().max(2048).optional(),
    filename: z.string().trim().max(155).optional(),
    htmlBase64: z.string().min(4).max(14 * 1024 * 1024).optional(),
    sourceAssetId: z.string().trim().max(191).optional(),
    accountRequired: ACCESS_ENUM.optional(),
    lanOnly: ACCESS_ENUM.optional(),
    topicId: z.string().trim().max(80).optional(),
    topicName: z.string().trim().max(80).optional(),
    readScope: z.string().trim().max(60).optional(),
    downloadScope: z.string().trim().max(60).optional(),
    autoSyncEnabled: z.boolean().optional(),
    versionLabel: z.string().trim().max(32).optional(),
    changeNote: z.string().trim().max(240).optional(),
}).strict();

const UpdateBodySchema = z.object({
    requestId: z.string().trim().min(8).max(128).optional(),
    publicationId: z.string().trim().min(1).max(80).optional(),
    resourceId: z.string().trim().min(1).max(180),
    sessionId: z.string().trim().min(1).max(191),
    messageId: z.string().trim().min(1).max(191),
    kind: z.enum(['hosted_html', 'link']),
    expectedRevision: z.string().trim().max(128).optional(),
    forceOverwrite: z.boolean().optional(),
    name: z.string().trim().min(1).max(60).optional(),
    project: z.string().trim().min(1).max(40).optional(),
    type: z.string().trim().min(1).max(40).optional(),
    description: z.string().trim().max(250).optional(),
    background: z.string().trim().max(600).nullable().optional(),
    conclusion: z.string().trim().max(600).nullable().optional(),
    submittedToExecutive: z.boolean().optional(),
    url: z.string().trim().max(2048).optional(),
    filename: z.string().trim().max(155).optional(),
    htmlBase64: z.string().min(4).max(14 * 1024 * 1024).optional(),
    sourceAssetId: z.string().trim().max(191).optional(),
    accountRequired: ACCESS_ENUM.optional(),
    lanOnly: ACCESS_ENUM.optional(),
    topicId: z.string().trim().max(80).optional(),
    topicName: z.string().trim().max(80).optional(),
    readScope: z.string().trim().max(60).optional(),
    downloadScope: z.string().trim().max(60).optional(),
    autoSyncEnabled: z.boolean().optional(),
    versionLabel: z.string().trim().max(32).optional(),
    changeNote: z.string().trim().max(240).nullable().optional(),
}).strict();

const AutoSyncToggleBodySchema = z.object({
    enabled: z.boolean(),
}).strict();

const AutoSyncReportBodySchema = z.object({
    publicationId: z.string().trim().min(1).max(80),
    sessionId: z.string().trim().min(1).max(191),
    messageId: z.string().trim().max(191).optional(),
    stage: z.enum(['final', 'draft', 'preview']),
    filename: z.string().trim().min(1).max(155),
    htmlBase64: z.string().min(4).max(14 * 1024 * 1024),
    sourceAssetId: z.string().trim().max(191).optional(),
    name: z.string().trim().min(1).max(60).optional(),
    description: z.string().trim().max(250).optional(),
    versionLabel: z.string().trim().max(32).optional(),
    changeNote: z.string().trim().max(240).optional(),
}).strict();

const SsoLaunchBodySchema = z.object({
    resourceUrl: z.string().trim().min(1).max(2048),
}).strict();

const AgentCreateBodySchema = z.object({
    sessionId: z.string().trim().min(1).max(191),
    kind: NativeResourceKindSchema,
    name: z.string().trim().min(1).max(60),
    project: z.string().trim().min(1).max(40),
    type: z.string().trim().min(1).max(40),
    description: z.string().trim().max(250).default(''),
    background: z.string().trim().max(600).optional(),
    conclusion: z.string().trim().max(600).optional(),
    submittedToExecutive: z.boolean().optional(),
    url: z.string().trim().max(2048).optional(),
    repoUrl: z.string().trim().max(2048).optional(),
    filename: z.string().trim().max(155).optional(),
    htmlBase64: z.string().min(4).max(14 * 1024 * 1024).optional(),
    bundleToken: z.string().trim().min(8).max(120).optional(),
    accountRequired: ACCESS_ENUM.optional(),
    lanOnly: ACCESS_ENUM.optional(),
    topicId: z.string().trim().max(80).optional(),
    readScope: z.string().trim().max(60).optional(),
    downloadScope: z.string().trim().max(60).optional(),
    autoSyncEnabled: z.boolean().optional(),
    versionLabel: z.string().trim().max(32).optional(),
    changeNote: z.string().trim().max(240).optional(),
}).strict();

const AgentUpdateBodySchema = z.object({
    sessionId: z.string().trim().min(1).max(191),
    resourceId: z.string().trim().min(2).max(80),
    expectedRevision: z.string().trim().min(1).max(128),
    name: z.string().trim().min(1).max(60).optional(),
    project: z.string().trim().min(1).max(40).optional(),
    type: z.string().trim().min(1).max(40).optional(),
    description: z.string().trim().max(250).optional(),
    background: z.string().trim().max(600).nullable().optional(),
    conclusion: z.string().trim().max(600).nullable().optional(),
    url: z.string().trim().max(2048).optional(),
    repoUrl: z.string().trim().max(2048).nullable().optional(),
    filename: z.string().trim().max(155).optional(),
    htmlBase64: z.string().min(4).max(14 * 1024 * 1024).optional(),
    bundleToken: z.string().trim().min(8).max(120).optional(),
    accountRequired: ACCESS_ENUM.optional(),
    lanOnly: ACCESS_ENUM.optional(),
    versionLabel: z.string().trim().max(32).optional(),
    changeNote: z.string().trim().max(240).nullable().optional(),
}).strict();

function extractBearer(req: FastifyRequest): string | null {
    const auth = req.headers.authorization;
    if (typeof auth === 'string') {
        const m = auth.match(/^Bearer\s+(\S+)$/i);
        if (m?.[1]) return m[1];
    }
    const cookies = readSessionCookies(req.headers.cookie);
    if (cookies.length > 0) return cookies[0];
    return null;
}

function normalizeHttpUrl(raw: string | undefined): string | null {
    if (!raw?.trim()) return null;
    try {
        const u = new URL(raw.trim());
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
        if (u.username || u.password) return null;
        if (u.href.length > 2048) return null;
        return u.href;
    } catch {
        return null;
    }
}

function normalizeUrlCompareKey(raw: string | undefined): string {
    const clean = normalizeHttpUrl(raw);
    if (!clean) return '';
    try {
        const u = new URL(clean);
        u.hash = '';
        return `${u.origin.toLowerCase()}${u.pathname.replace(/\/+$/, '')}${u.search}`;
    } catch {
        return clean.toLowerCase();
    }
}

function decodeValidatedHtml(filename: string | undefined, htmlBase64: string | undefined, maxBytes: number): { filename: string; bytes: Buffer; sha256: string } {
    const cleanName = (filename ?? '').trim();
    if (!SAFE_HTML_FILENAME_RE.test(cleanName) || !isWellFormedUtf16(cleanName)) {
        throw new ResourceHubClientError(400, 'invalid_html_filename', '仅支持有效的 .html / .htm 单文件名称');
    }
    if (typeof htmlBase64 !== 'string' || !htmlBase64.trim()) {
        throw new ResourceHubClientError(400, 'missing_html_content', '缺少 HTML 文件内容');
    }
    const normalizedB64 = htmlBase64.trim();
    const maxB64Len = Math.ceil(maxBytes / 3) * 4 + 4;
    if (normalizedB64.length > maxB64Len) {
        throw new ResourceHubClientError(413, 'html_too_large', `HTML 文件超过上限 ${Math.round(maxBytes / (1024 * 1024))} MB`);
    }
    const bytes = Buffer.from(normalizedB64, 'base64');
    if (bytes.length === 0 || bytes.toString('base64') !== normalizedB64) {
        throw new ResourceHubClientError(400, 'invalid_html_base64', 'HTML 文件 Base64 编码无效');
    }
    if (bytes.length > maxBytes) {
        throw new ResourceHubClientError(413, 'html_too_large', `HTML 文件超过上限 ${Math.round(maxBytes / (1024 * 1024))} MB`);
    }
    try {
        new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
        throw new ResourceHubClientError(400, 'invalid_html_utf8', 'HTML 文件必须为 UTF-8 编码');
    }
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return { filename: cleanName, bytes, sha256 };
}

function handleError(reply: FastifyReply, err: unknown) {
    if (err instanceof AccessError) {
        return reply.code(err.status).send({
            error: err.code,
            message: err.message,
            ...(err.details ?? {}),
        });
    }
    if (err instanceof ResourceHubClientError) {
        return reply.code(err.status).send({
            error: err.code,
            message: err.message,
            ...(err.detail ?? {}),
        });
    }
    console.error('[resourceHub] unexpected error:', err);
    return reply.code(500).send({ error: 'internal_error', message: '资源中心操作失败，请稍后重试' });
}

interface IdempotencyEntry {
    fingerprint: string;
    expiresAt: number;
    promise: Promise<{ status: number; body: Record<string, unknown> }>;
}

export function registerResourceHubRoutes(app: FastifyInstance, deps: ResourceHubRouteDeps): void {
    const readConfig = deps.readConfig ?? readResourceHubConfig;
    const nativeEnabled = deps.nativeEnabled ?? isNativeResourceHubEnabled;
    const store = deps.store ?? resourceHubStore;
    const nativeStore = deps.nativeStore ?? nativeResourceHubStore;
    const now = deps.now ?? (() => Date.now());

    const idempotencyCache = new Map<string, IdempotencyEntry>();
    let inFlightGlobal = 0;
    const inFlightByAccount = new Map<string, number>();
    const resourceLockChains = new Map<string, Promise<void>>();

    function assertStoreReadable(): void {
        try {
            store.assertReadable();
        } catch {
            throw new ResourceHubClientError(
                503,
                'resource_hub_store_unreadable',
                '资源中心本地发布记录存储损坏或不可读，已暂停操作以保护现有数据，请联系管理员检查存储文件',
            );
        }
    }

    async function withResourceLock<T>(lockKey: string, run: () => Promise<T>): Promise<T> {
        const prev = resourceLockChains.get(lockKey) ?? Promise.resolve();
        let release!: () => void;
        const gate = new Promise<void>((resolve) => { release = resolve; });
        const tail = prev.then(() => gate, () => gate);
        resourceLockChains.set(lockKey, tail);
        await prev.catch(() => {});
        try {
            return await run();
        } finally {
            release();
            if (resourceLockChains.get(lockKey) === tail) {
                resourceLockChains.delete(lockKey);
            }
        }
    }

    let cachedClientKey = '';
    let cachedClient: ReturnType<typeof createResourceHubClient> | null = null;

    function getClient(cfg: ResolvedResourceHubConfig) {
        const key = `${cfg.mcpUrl}|${cfg.webUrl}|${cfg.serverName}|${cfg.tlsPinSha256 ?? ''}|${cfg.ssoExchangePath ?? ''}`;
        if (cachedClient && cachedClientKey === key) return cachedClient;
        cachedClientKey = key;
        cachedClient = createResourceHubClient({
            config: cfg,
            requestImpl: deps.requestImpl,
            readSecret: deps.readSecret,
            now,
        });
        return cachedClient;
    }

    function sweepIdempotency(): void {
        const t = now();
        for (const [k, v] of idempotencyCache) {
            if (v.expiresAt <= t) idempotencyCache.delete(k);
        }
    }

    type AuthResult =
        | { mode: 'external'; actor: ResourceHubActor; cfg: ResolvedResourceHubConfig; identity: MarketplaceRuntimeIdentity }
        | { mode: 'native'; actor: ResourceHubActor };

    async function authenticateActorCore(
        req: FastifyRequest,
        reply: FastifyReply,
        opts?: { allowSessionToken?: boolean; allowPublicGroupRead?: boolean },
    ): Promise<ResourceHubActor | null> {
        const headerOrigin = typeof req.headers.origin === 'string' ? req.headers.origin.trim() : '';
        if (headerOrigin && headerOrigin !== deps.origin) {
            reply.code(403).send({ error: 'invalid_origin', message: '请求来源不受信任' });
            return null;
        }
        const hasAuthHeader = typeof req.headers.authorization === 'string' && /^Bearer\s+\S+$/i.test(req.headers.authorization);
        const token = extractBearer(req);
        if (!token) {
            reply.code(401).send({ error: 'unauthorized', message: '请先登录 Yulor' });
            return null;
        }
        if (!hasAuthHeader && req.method !== 'GET' && req.method !== 'HEAD' && headerOrigin !== deps.origin) {
            reply.code(403).send({ error: 'invalid_origin', message: '缺少可信请求来源' });
            return null;
        }
        const verified = await deps.verifyToken(token).catch(() => null);
        if (!verified) {
            reply.code(401).send({ error: 'unauthorized', message: '登录态已失效，请重新登录' });
            return null;
        }
        const actor = await deps.loadActor(verified.userId, verified.kind, verified.extras).catch(() => null);
        if (!actor || !actor.enabled) {
            reply.code(403).send({ error: 'account_disabled', message: '当前账号已被停用' });
            return null;
        }
        if (actor.approvalPending) {
            reply.code(403).send({ error: 'approval_pending', message: '当前账号待管理员审核通过后方可使用' });
            return null;
        }
        if (actor.isGroupBot && (!opts?.allowPublicGroupRead || req.method !== 'GET'
            || verified.kind !== 'session' || actor.tokenKind !== 'session' || !actor.sessionId)) {
            reply.code(403).send({ error: 'group_session_forbidden', message: '群聊机器人仅可检索和阅读已审核的公开资源' });
            return null;
        }
        if (!opts?.allowSessionToken && actor.tokenKind === 'session') {
            reply.code(403).send({ error: 'web_or_device_required', message: '该操作需要本人在 Yulor 界面中确认执行' });
            return null;
        }
        return actor;
    }

    async function authenticate(
        req: FastifyRequest,
        reply: FastifyReply,
        opts?: { allowSessionToken?: boolean },
    ): Promise<AuthResult | null> {
        const actor = await authenticateActorCore(req, reply, opts);
        if (!actor) return null;
        const cfg = readConfig();
        if (cfg) {
            const identity = await deps.loadAccountIdentity(actor.id).catch(() => null);
            if (!identity) {
                reply.code(403).send({ error: 'identity_unavailable', message: '无法读取当前账号身份信息' });
                return null;
            }
            return { mode: 'external', actor, cfg, identity };
        }
        if (nativeEnabled()) {
            return { mode: 'native', actor };
        }
        reply.code(503).send({ error: 'resource_hub_not_configured', message: '当前站点尚未配置资源中心对接' });
        return null;
    }

    async function authenticateNative(
        req: FastifyRequest,
        reply: FastifyReply,
        opts?: { allowSessionToken?: boolean; allowPublicGroupRead?: boolean },
    ): Promise<ResourceHubActor | null> {
        const actor = await authenticateActorCore(req, reply, opts);
        if (!actor) return null;
        if (readConfig() !== null || !nativeEnabled()) {
            reply.code(503).send({ error: 'native_resource_hub_disabled', message: '当前站点未启用内置原生资源中心' });
            return null;
        }
        return actor;
    }

    async function withUploadSlot<T>(accountId: string, run: () => Promise<T>): Promise<T> {
        const acctCount = inFlightByAccount.get(accountId) ?? 0;
        if (inFlightGlobal >= MAX_CONCURRENT_GLOBAL || acctCount >= MAX_CONCURRENT_PER_ACCOUNT) {
            throw new ResourceHubClientError(429, 'upload_concurrency_limit', '当前发布请求较多，请稍候几秒再试');
        }
        inFlightGlobal += 1;
        inFlightByAccount.set(accountId, acctCount + 1);
        try {
            return await run();
        } finally {
            inFlightGlobal = Math.max(0, inFlightGlobal - 1);
            const cur = (inFlightByAccount.get(accountId) ?? 1) - 1;
            if (cur <= 0) inFlightByAccount.delete(accountId);
            else inFlightByAccount.set(accountId, cur);
        }
    }

    async function runIdempotent(
        accountId: string,
        scope: 'publish' | 'update',
        requestId: string | undefined,
        fingerprint: string,
        reply: FastifyReply,
        run: () => Promise<{ status: number; body: Record<string, unknown> }>,
    ) {
        if (!requestId) {
            try {
                const res = await run();
                return reply.code(res.status).send(res.body);
            } catch (err) {
                return handleError(reply, err);
            }
        }
        sweepIdempotency();
        const key = `${accountId}:${scope}:${requestId}`;
        const existing = idempotencyCache.get(key);
        if (existing) {
            if (existing.fingerprint !== fingerprint) {
                return reply.code(409).send({
                    error: 'idempotency_conflict',
                    message: '相同的请求编号被用于不同内容，请刷新后重试',
                });
            }
            const res = await existing.promise;
            return reply.code(res.status).send(res.body);
        }

        const promise = run().catch((err) => {
            // Evict failed non-2xx attempts so user can fix and retry with a fresh attempt,
            // except 409 revision_conflict which should also let user retry cleanly.
            idempotencyCache.delete(key);
            if (err instanceof AccessError) {
                return {
                    status: err.status,
                    body: { error: err.code, message: err.message, ...(err.details ?? {}) },
                };
            }
            if (err instanceof ResourceHubClientError) {
                return {
                    status: err.status,
                    body: { error: err.code, message: err.message, ...(err.detail ?? {}) },
                };
            }
            console.error('[resourceHub] idempotent unexpected error:', err);
            return {
                status: 500,
                body: { error: 'internal_error', message: '资源中心操作失败，请稍后重试' },
            };
        });
        idempotencyCache.set(key, {
            fingerprint,
            expiresAt: now() + IDEMPOTENCY_TTL_MS,
            promise,
        });
        const res = await promise;
        return reply.code(res.status).send(res.body);
    }

    const pendingBundles = createPendingBundleUploadStore((bid) => nativeStore.cleanupBundleIfUnreferenced(bid));

    async function verifyMainSessionCookie(req: FastifyRequest): Promise<ResourceHubActor | null> {
        const cookies = readSessionCookies(req.headers.cookie);
        let matched: ResourceHubActor | null = null;
        for (const token of cookies) {
            const verified = await deps.verifyToken(token).catch(() => null);
            if (!verified || verified.kind !== 'web') continue;
            const actor = await deps.loadActor(verified.userId, verified.kind, verified.extras).catch(() => null);
            if (!actor || !actor.enabled || actor.approvalPending || actor.isGroupBot) continue;
            if (matched && matched.id !== actor.id) return null;
            matched = actor;
        }
        return matched;
    }

    const appsController = registerIsolatedAppsRoutes(app, {
        mainOrigin: deps.origin,
        appsOriginRaw: deps.appsOrigin,
        loadActor: deps.loadActor,
        verifyMainSessionCookie,
        nativeStore,
        allowLoopbackUpstream: deps.allowLoopbackUpstream,
        now,
    });
    setConfiguredAppsOriginForProjection(appsController.appsOrigin?.pattern ?? null);

    // Mount built-in pure-MIT native Resource Center endpoints (library, preview, download, bundles, topics, comments, executive controls, admin settings)
    registerNativeResourceHubRoutes(app, {
        authenticateNative,
        withUploadSlot,
        withResourceLock,
        listActiveMembers: deps.listActiveMembers,
        onExecutiveFollowUp: deps.onExecutiveFollowUp,
        onTopicItemAdded: deps.onTopicItemAdded,
        onResourcePendingReview: deps.onResourcePendingReview,
        onResourceReviewed: deps.onResourceReviewed,
        onResourceComment: deps.onResourceComment,
        appsController,
        pendingBundles,
        allowLoopbackUpstream: deps.allowLoopbackUpstream,
        internalAppAllowedHosts: deps.internalAppAllowedHosts,
        nativeStore,
        now,
    });

    // 1. Dynamic Resource Hub configuration & capabilities (projects, types, topics, visibility, SSO)
    app.get('/v1/lmc/resource-hub/config', async (req, reply) => {
        const auth = await authenticate(req, reply);
        if (!auth) return;
        if (auth.mode === 'native') {
            try {
                const viewer = toViewerContext(auth.actor);
                const lib = nativeStore.getLibraryForViewer(viewer, { includeArchived: false });
                return reply.send({
                    enabled: true,
                    mode: 'native',
                    name: '资源中心',
                    nameEn: 'Resource Hub',
                    webUrl: '/resources',
                    projects: lib.projects,
                    types: lib.types,
                    maxHtmlBytes: MAX_NATIVE_HTML_BYTES,
                    maxBundleZipBytes: MAX_NATIVE_BUNDLE_ZIP_BYTES,
                    appsOriginConfigured: Boolean(appsController.appsOrigin),
                    appsOrigin: appsController.appsOrigin?.pattern ?? null,
                    supportsTopics: true,
                    topics: lib.topics.map((t) => ({ id: t.id, name: t.name })),
                    supportsVisibility: true,
                    ssoEnabled: false,
                    marketplaceItemId: null,
                    canManage: auth.actor.role === 'admin' || auth.actor.resourceHubAdmin === true,
                    isExecutive: viewer.isExecutive,
                });
            } catch (err) {
                return handleError(reply, err);
            }
        }
        const { cfg, identity } = auth;
        const client = getClient(cfg);
        const [caps, topicsRes] = await Promise.all([
            client.inspectSchemaCapabilities(identity),
            client.listTopics(identity),
        ]);
        return reply.send({
            enabled: true,
            mode: 'external',
            name: cfg.name,
            nameEn: cfg.nameEn,
            webUrl: cfg.webUrl,
            projects: [...cfg.projects],
            types: [...cfg.types],
            maxHtmlBytes: cfg.maxHtmlBytes,
            supportsTopics: topicsRes.supported || caps.supportsTopics,
            topics: topicsRes.topics,
            supportsVisibility: caps.supportsVisibility,
            ssoEnabled: Boolean(cfg.ssoExchangePath),
            marketplaceItemId: cfg.marketplaceItemId,
        });
    });

    // 2. List persisted publications for the account (session tokens strictly scoped to their own session)
    app.get('/v1/lmc/resource-hub/publications', async (req, reply) => {
        const auth = await authenticate(req, reply, { allowSessionToken: true });
        if (!auth) return;
        const { actor } = auth;
        const query = req.query as { sessionId?: string } | undefined;
        let sessionId = typeof query?.sessionId === 'string' && query.sessionId.trim()
            ? query.sessionId.trim().slice(0, 191)
            : undefined;
        if (actor.tokenKind === 'session') {
            if (!actor.sessionId) {
                return reply.code(403).send({ error: 'session_scope_required', message: '会话令牌必须绑定当前会话后方可查询发布记录' });
            }
            if (sessionId && sessionId !== actor.sessionId) {
                return reply.code(403).send({ error: 'session_mismatch', message: '会话令牌只能查询当前会话的资源发布记录' });
            }
            sessionId = actor.sessionId;
        }
        if (sessionId) {
            const owns = await deps.verifySessionOwner(actor.id, sessionId).catch(() => false);
            if (!owns) {
                return reply.code(403).send({ error: 'session_forbidden', message: '无权访问该会话的资源发布记录' });
            }
        }
        try {
            assertStoreReadable();
        } catch (err) {
            return handleError(reply, err);
        }
        const publications = store.listByAccount(actor.id, { sessionId });
        return reply.send({ publications });
    });

    // 3. Pre-publish duplicate check (local session bindings + live upstream search by URL and title)
    app.post('/v1/lmc/resource-hub/check-duplicates', async (req, reply) => {
        const auth = await authenticate(req, reply);
        if (!auth) return;
        const parsed = CheckDuplicatesBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: 'invalid_request', message: '查重参数无效' });
        }
        const { actor } = auth;
        const input = parsed.data;
        if (input.sessionId) {
            const owns = await deps.verifySessionOwner(actor.id, input.sessionId).catch(() => false);
            if (!owns) {
                return reply.code(403).send({ error: 'session_forbidden', message: '无权查询该会话的发布记录' });
            }
        }

        const matchesMap = new Map<string, {
            resourceId: string;
            name: string;
            project: string;
            type: string;
            url: string;
            owner?: string;
            updated?: string;
            editRevision?: string;
            hosted?: boolean;
            canEdit?: boolean;
            matchReason: 'same_session_file' | 'same_url' | 'similar_title';
            publicationId?: string;
        }>();

        const targetUrlKey = normalizeUrlCompareKey(input.url);
        const normFilename = normalizeTargetFilename(input.filename);

        // Local bindings first (exact session filename or URL)
        try {
            assertStoreReadable();
        } catch (err) {
            return handleError(reply, err);
        }
        const localPubs = store.listByAccount(actor.id, { sessionId: input.sessionId });
        for (const pub of localPubs) {
            if (normFilename && pub.kind === 'hosted_html' && normalizeTargetFilename(pub.filename) === normFilename) {
                matchesMap.set(pub.resourceId, {
                    resourceId: pub.resourceId,
                    name: pub.name,
                    project: pub.project,
                    type: pub.type,
                    url: pub.resourceUrl,
                    editRevision: pub.lastKnownRevision,
                    hosted: true,
                    canEdit: true,
                    matchReason: 'same_session_file',
                    publicationId: pub.id,
                });
            } else if (targetUrlKey && normalizeUrlCompareKey(pub.resourceUrl) === targetUrlKey) {
                matchesMap.set(pub.resourceId, {
                    resourceId: pub.resourceId,
                    name: pub.name,
                    project: pub.project,
                    type: pub.type,
                    url: pub.resourceUrl,
                    editRevision: pub.lastKnownRevision,
                    hosted: pub.kind === 'hosted_html',
                    canEdit: true,
                    matchReason: 'same_url',
                    publicationId: pub.id,
                });
            }
        }

        const searchQueries: Array<{ q: string; reason: 'same_url' | 'similar_title' }> = [];
        if (input.url && normalizeHttpUrl(input.url)) {
            searchQueries.push({ q: input.url.trim(), reason: 'same_url' });
        }
        if (input.name && input.name.trim().length >= 2) {
            searchQueries.push({ q: input.name.trim().slice(0, 60), reason: 'similar_title' });
        }

        let upstreamError: string | null = null;
        if (auth.mode === 'native') {
            const viewer = toViewerContext(actor);
            for (const sq of searchQueries) {
                try {
                    const items = nativeStore.searchResourcesForViewer(viewer, { q: sq.q, limit: 10 });
                    for (const r of items) {
                        const existingLocal = store.findByResourceId(actor.id, r.id);
                        const isExactUrl = Boolean(targetUrlKey && normalizeUrlCompareKey(r.url) === targetUrlKey);
                        const reason = matchesMap.get(r.id)?.matchReason ?? (isExactUrl ? 'same_url' : sq.reason);
                        matchesMap.set(r.id, {
                            resourceId: r.id,
                            name: r.name,
                            project: r.project,
                            type: r.type,
                            url: r.url,
                            owner: r.ownerName,
                            updated: new Date(r.updatedAt).toISOString().slice(0, 10),
                            editRevision: r.editRevision,
                            hosted: r.hosted,
                            canEdit: r.canEdit,
                            matchReason: reason,
                            ...(existingLocal ? { publicationId: existingLocal.id } : {}),
                        });
                    }
                } catch (err) {
                    console.error('[resourceHub] native check-duplicates error:', err);
                    upstreamError = '查重服务暂时不可用';
                }
            }
            return reply.send({
                matches: [...matchesMap.values()].slice(0, 12),
                ...(upstreamError ? { warning: upstreamError } : {}),
            });
        }

        const { cfg, identity } = auth;
        const client = getClient(cfg);
        for (const sq of searchQueries) {
            try {
                const res = await client.searchResources(identity, { query: sq.q, limit: 10 });
                for (const r of res.resources) {
                    if (!r?.id) continue;
                    const existingLocal = store.findByResourceId(actor.id, r.id);
                    const isExactUrl = Boolean(targetUrlKey && normalizeUrlCompareKey(r.url) === targetUrlKey);
                    const reason = matchesMap.get(r.id)?.matchReason ?? (isExactUrl ? 'same_url' : sq.reason);
                    matchesMap.set(r.id, {
                        resourceId: r.id,
                        name: r.name,
                        project: r.project,
                        type: r.type,
                        url: r.url ?? '',
                        owner: r.owner,
                        updated: r.updated,
                        editRevision: r.editRevision,
                        hosted: Boolean(r.hosted),
                        canEdit: r.canEdit,
                        matchReason: reason,
                        ...(existingLocal ? { publicationId: existingLocal.id } : {}),
                    });
                }
            } catch (err) {
                upstreamError = err instanceof Error ? err.message : '查重连接资源中心失败';
            }
        }

        return reply.send({
            matches: [...matchesMap.values()].slice(0, 12),
            ...(upstreamError ? { warning: upstreamError } : {}),
        });
    });

    // 4. First-time Publish (Web/Device-only, explicit user confirmation required)
    app.post('/v1/lmc/resource-hub/publish', { bodyLimit: MAX_UPLOAD_BODY_LIMIT }, async (req, reply) => {
        const auth = await authenticate(req, reply);
        if (!auth) return;
        const parsed = PublishBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: 'invalid_request', message: '请检查名称、项目、类型或内容格式' });
        }
        const { actor } = auth;
        const input = parsed.data;
        let allowedProjects: readonly string[];
        let allowedTypes: readonly string[];
        const maxHtmlBytes = auth.mode === 'native' ? MAX_NATIVE_HTML_BYTES : auth.cfg.maxHtmlBytes;
        try {
            if (auth.mode === 'native') {
                const tax = nativeStore.getTaxonomy();
                allowedProjects = tax.projects;
                allowedTypes = tax.types;
            } else {
                allowedProjects = auth.cfg.projects;
                allowedTypes = auth.cfg.types;
            }
        } catch (err) {
            return handleError(reply, err);
        }
        if (!allowedProjects.includes(input.project) || !allowedTypes.includes(input.type)) {
            return reply.code(400).send({ error: 'invalid_category', message: '所选项目或类型不在资源中心允许列表中' });
        }
        const owns = await deps.verifySessionOwner(actor.id, input.sessionId).catch(() => false);
        if (!owns) {
            return reply.code(403).send({ error: 'session_forbidden', message: '无权从该会话发布资源' });
        }

        let htmlPayload: { filename: string; bytes: Buffer; sha256: string } | null = null;
        let normalizedUrl: string | null = null;
        try {
            if (input.kind === 'hosted_html') {
                htmlPayload = decodeValidatedHtml(input.filename, input.htmlBase64, maxHtmlBytes);
            } else {
                normalizedUrl = normalizeHttpUrl(input.url);
                if (!normalizedUrl) {
                    throw new ResourceHubClientError(400, 'invalid_url', '请提供有效的 HTTP(S) 网页链接');
                }
            }
        } catch (err) {
            return handleError(reply, err);
        }

        const fingerprint = createHash('sha256')
            .update(JSON.stringify([
                input.sessionId,
                input.messageId,
                input.kind,
                input.name,
                input.project,
                input.type,
                input.description,
                input.background ?? '',
                input.conclusion ?? '',
                input.submittedToExecutive === true,
                normalizedUrl ?? '',
                htmlPayload?.filename ?? '',
                htmlPayload?.sha256 ?? '',
                input.sourceAssetId ?? '',
                input.accountRequired ?? '',
                input.lanOnly ?? '',
                input.topicId ?? '',
                input.topicName ?? '',
                input.readScope ?? '',
                input.downloadScope ?? '',
                input.autoSyncEnabled === true,
            ]))
            .digest('hex');

        return runIdempotent(actor.id, 'publish', input.requestId, fingerprint, reply, () =>
            withUploadSlot(actor.id, async () => {
                // Fail fast before creating any resource if local persistence is unreadable.
                assertStoreReadable();

                if (auth.mode === 'native') {
                    nativeStore.assertReadable();
                    const permMapping = mapSimpleScopesToPermissions(input.readScope, input.downloadScope);
                    let savedAsset: { assetFile: string; sha256: string; size: number } | undefined;
                    if (input.kind === 'hosted_html' && htmlPayload) {
                        savedAsset = saveNativeHtmlAsset(htmlPayload.bytes);
                    }
                    const ts = now();
                    let createdRec;
                    try {
                        createdRec = nativeStore.createResource(
                            {
                                kind: input.kind,
                                name: input.name,
                                project: input.project,
                                type: input.type,
                                description: input.description,
                                background: input.background,
                                conclusion: input.conclusion,
                                ownerName: actor.displayName,
                                url: normalizedUrl ?? undefined,
                                assetFile: savedAsset?.assetFile,
                                filename: htmlPayload?.filename,
                                sha256: savedAsset?.sha256,
                                size: savedAsset?.size,
                                accountRequired: input.accountRequired,
                                lanOnly: input.lanOnly,
                                source: 'chat',
                                inheritPermissions: permMapping.inheritPermissions,
                                permissions: permMapping.permissions,
                                topicIds: input.topicId ? [input.topicId] : undefined,
                                submittedToExecutive: input.submittedToExecutive,
                                versionLabel: input.versionLabel,
                                changeNote: input.changeNote,
                            },
                            { ...toViewerContext(actor), displayName: actor.displayName },
                            ts,
                        );
                    } catch (createErr) {
                        if (savedAsset?.assetFile) {
                            nativeStore.cleanupAssetIfUnreferenced(savedAsset.assetFile);
                        }
                        throw createErr;
                    }
                    if (createdRec.reviewStatus === 'pending' && deps.onResourcePendingReview) {
                        void Promise.resolve(deps.onResourcePendingReview({
                            resourceId: createdRec.id,
                            resourceName: createdRec.name,
                            project: createdRec.project,
                            type: createdRec.type,
                            authorAccountId: createdRec.createdBy,
                            authorName: createdRec.createdByName,
                            summary: createdRec.conclusion || createdRec.description || '',
                            versionLabel: createdRec.versionLabel,
                            editRevision: createdRec.editRevision,
                            reviewerAccountIds: [createdRec.createdBy],
                        })).catch(() => {});
                    }
                    const targetKey = input.kind === 'hosted_html'
                        ? (input.sourceAssetId ? `file:${input.sourceAssetId}` : `file_name:${normalizeTargetFilename(htmlPayload?.filename)}`)
                        : `url:${normalizeUrlCompareKey(normalizedUrl ?? createdRec.url)}`;
                    const publication = store.upsertPublication({
                        id: makePublicationId(),
                        accountId: actor.id,
                        sessionId: input.sessionId,
                        messageId: input.messageId,
                        targetKey,
                        kind: input.kind,
                        resourceId: createdRec.id,
                        resourceUrl: createdRec.url,
                        name: createdRec.name,
                        project: createdRec.project,
                        type: createdRec.type,
                        description: createdRec.description,
                        ...(htmlPayload ? { filename: htmlPayload.filename } : {}),
                        ...(input.sourceAssetId ? { sourceAssetId: input.sourceAssetId } : {}),
                        ...(savedAsset?.sha256 ? { sha256: savedAsset.sha256 } : {}),
                        ...(savedAsset?.size !== undefined ? { size: savedAsset.size } : {}),
                        lastKnownRevision: createdRec.editRevision,
                        ...(input.accountRequired !== undefined ? { accountRequired: input.accountRequired } : {}),
                        ...(input.lanOnly !== undefined ? { lanOnly: input.lanOnly } : {}),
                        ...(input.topicId ? { topicId: input.topicId } : {}),
                        ...(input.topicId && input.topicName ? { topicName: input.topicName } : {}),
                        ...(input.readScope ? { readScope: input.readScope } : {}),
                        ...(input.downloadScope ? { downloadScope: input.downloadScope } : {}),
                        autoSyncEnabled: input.kind === 'hosted_html' && input.autoSyncEnabled === true,
                        createdAt: ts,
                        updatedAt: ts,
                        lastSyncedAt: ts,
                        lastSyncStatus: 'ok',
                        history: [
                            {
                                action: 'publish',
                                at: ts,
                                revision: createdRec.editRevision,
                                ...(savedAsset?.sha256 ? { sha256: savedAsset.sha256 } : {}),
                                messageId: input.messageId,
                            },
                        ],
                    });
                    return {
                        status: 200,
                        body: {
                            publication,
                            created: true,
                            resource: createdRec,
                        },
                    };
                }

                const { cfg, identity } = auth;
                const client = getClient(cfg);
                let remote: ResourceHubRemoteRecord;
                let created = true;
                let sha256: string | undefined;
                let size: number | undefined;

                if (input.kind === 'hosted_html' && htmlPayload) {
                    const res = await client.createHostedHtml(identity, {
                        name: input.name,
                        project: input.project,
                        type: input.type,
                        filename: htmlPayload.filename,
                        htmlBytes: htmlPayload.bytes,
                        description: input.description,
                        owner: actor.displayName,
                        accountRequired: input.accountRequired,
                        lanOnly: input.lanOnly,
                        topicId: input.topicId,
                        readScope: input.readScope,
                        downloadScope: input.downloadScope,
                    });
                    remote = res.resource;
                    created = res.created;
                    sha256 = res.sha256;
                    size = res.size;
                } else {
                    const res = await client.createLink(identity, {
                        name: input.name,
                        project: input.project,
                        type: input.type,
                        url: normalizedUrl!,
                        description: input.description,
                        owner: actor.displayName,
                        accountRequired: input.accountRequired,
                        lanOnly: input.lanOnly,
                        topicId: input.topicId,
                        readScope: input.readScope,
                        downloadScope: input.downloadScope,
                    });
                    remote = res.resource;
                }

                // Read back authoritative editRevision & URL when not returned inline.
                let editRevision = remote.editRevision ?? '';
                if (!editRevision) {
                    try {
                        const verified = await client.getResource(identity, remote.id);
                        remote = verified.resource;
                        editRevision = verified.resource.editRevision ?? '';
                        if (verified.sha256) sha256 = verified.sha256;
                        if (verified.size !== undefined) size = verified.size;
                    } catch {
                        // Keep initial response if read-back transiently fails
                    }
                }

                const ts = now();
                const existing = store.findByResourceId(actor.id, remote.id);
                const targetKey = input.kind === 'hosted_html'
                    ? (input.sourceAssetId ? `file:${input.sourceAssetId}` : `file_name:${normalizeTargetFilename(htmlPayload?.filename)}`)
                    : `url:${normalizeUrlCompareKey(normalizedUrl ?? remote.url)}`;
                const publication = store.upsertPublication({
                    id: existing?.id ?? makePublicationId(),
                    accountId: actor.id,
                    sessionId: input.sessionId,
                    messageId: input.messageId,
                    targetKey,
                    kind: input.kind,
                    resourceId: remote.id,
                    resourceUrl: remote.url || normalizedUrl || cfg.webUrl,
                    name: remote.name || input.name,
                    project: remote.project || input.project,
                    type: remote.type || input.type,
                    description: remote.description ?? input.description,
                    ...(htmlPayload ? { filename: htmlPayload.filename } : {}),
                    ...(input.sourceAssetId ? { sourceAssetId: input.sourceAssetId } : {}),
                    ...(sha256 ? { sha256 } : {}),
                    ...(size !== undefined ? { size } : {}),
                    lastKnownRevision: editRevision,
                    ...(input.accountRequired !== undefined ? { accountRequired: input.accountRequired } : {}),
                    ...(input.lanOnly !== undefined ? { lanOnly: input.lanOnly } : {}),
                    ...(input.topicId ? { topicId: input.topicId } : {}),
                    ...(input.topicId && input.topicName ? { topicName: input.topicName } : {}),
                    ...(input.readScope ? { readScope: input.readScope } : {}),
                    ...(input.downloadScope ? { downloadScope: input.downloadScope } : {}),
                    autoSyncEnabled: input.kind === 'hosted_html' && input.autoSyncEnabled === true,
                    createdAt: existing?.createdAt ?? ts,
                    updatedAt: ts,
                    lastSyncedAt: ts,
                    lastSyncStatus: 'ok',
                    history: [
                        {
                            action: created ? 'publish' : 'update',
                            at: ts,
                            revision: editRevision,
                            ...(sha256 ? { sha256 } : {}),
                            messageId: input.messageId,
                        },
                        ...(existing?.history ?? []),
                    ],
                });

                return {
                    status: 200,
                    body: {
                        publication,
                        created,
                        resource: remote,
                    },
                };
            }),
        );
    });

    // 5. In-Place Update (Web/Device-only, with online editRevision conflict check)
    app.post('/v1/lmc/resource-hub/update', { bodyLimit: MAX_UPLOAD_BODY_LIMIT }, async (req, reply) => {
        const auth = await authenticate(req, reply);
        if (!auth) return;
        const parsed = UpdateBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: 'invalid_request', message: '更新参数无效' });
        }
        const { actor } = auth;
        const input = parsed.data;
        let allowedProjects: readonly string[];
        let allowedTypes: readonly string[];
        const maxHtmlBytes = auth.mode === 'native' ? MAX_NATIVE_HTML_BYTES : auth.cfg.maxHtmlBytes;
        try {
            if (auth.mode === 'native') {
                const tax = nativeStore.getTaxonomy();
                allowedProjects = tax.projects;
                allowedTypes = tax.types;
            } else {
                allowedProjects = auth.cfg.projects;
                allowedTypes = auth.cfg.types;
            }
        } catch (err) {
            return handleError(reply, err);
        }
        if (input.project && !allowedProjects.includes(input.project)) {
            return reply.code(400).send({ error: 'invalid_category', message: '项目不在允许列表中' });
        }
        if (input.type && !allowedTypes.includes(input.type)) {
            return reply.code(400).send({ error: 'invalid_category', message: '类型不在允许列表中' });
        }
        const owns = await deps.verifySessionOwner(actor.id, input.sessionId).catch(() => false);
        if (!owns) {
            return reply.code(403).send({ error: 'session_forbidden', message: '无权操作该会话的资源更新' });
        }

        let htmlPayload: { filename: string; bytes: Buffer; sha256: string } | null = null;
        let normalizedUrl: string | null = null;
        try {
            if (input.kind === 'hosted_html' && input.htmlBase64 !== undefined) {
                htmlPayload = decodeValidatedHtml(input.filename, input.htmlBase64, maxHtmlBytes);
            } else if (input.kind === 'link' && input.url !== undefined) {
                normalizedUrl = normalizeHttpUrl(input.url);
                if (!normalizedUrl) {
                    throw new ResourceHubClientError(400, 'invalid_url', '请提供有效的 HTTP(S) 网页链接');
                }
            }
        } catch (err) {
            return handleError(reply, err);
        }

        const fingerprint = createHash('sha256')
            .update(JSON.stringify([
                input.publicationId ?? '',
                input.resourceId,
                input.sessionId,
                input.messageId,
                input.kind,
                input.expectedRevision ?? '',
                input.forceOverwrite === true,
                input.name ?? '',
                input.project ?? '',
                input.type ?? '',
                input.description ?? '',
                input.background ?? '',
                input.conclusion ?? '',
                input.submittedToExecutive ?? null,
                normalizedUrl ?? '',
                htmlPayload?.filename ?? '',
                htmlPayload?.sha256 ?? '',
                input.sourceAssetId ?? '',
                input.accountRequired ?? '',
                input.lanOnly ?? '',
                input.topicId ?? '',
                input.topicName ?? '',
                input.readScope ?? '',
                input.downloadScope ?? '',
                input.autoSyncEnabled ?? null,
            ]))
            .digest('hex');

        const lockKey = auth.mode === 'native' ? `native:${input.resourceId}` : `${actor.id}:${input.resourceId}`;
        return runIdempotent(actor.id, 'update', input.requestId, fingerprint, reply, () =>
            withUploadSlot(actor.id, () =>
                withResourceLock(lockKey, async () => {
                assertStoreReadable();
                let existing: ResourceHubPublication | null = null;
                if (input.publicationId) {
                    const byId = store.findById(actor.id, input.publicationId);
                    if (!byId || byId.resourceId !== input.resourceId) {
                        throw new ResourceHubClientError(400, 'publication_resource_mismatch', '所选发布记录与目标资源编号不一致');
                    }
                    existing = byId;
                } else {
                    existing = store.findByResourceId(actor.id, input.resourceId);
                }

                if (auth.mode === 'native') {
                    nativeStore.assertReadable();
                    const viewer = toViewerContext(actor);
                    const beforeRec = nativeStore.getResourceForViewer(input.resourceId, viewer)?.record;
                    const wasPendingBefore = (beforeRec?.reviewStatus ?? 'approved') === 'pending';
                    const prevEditRevisionBefore = beforeRec?.editRevision ?? null;
                    const baselineRevision = (input.expectedRevision?.trim() || existing?.lastKnownRevision || '').trim();
                    const permPatch = (input.readScope !== undefined || input.downloadScope !== undefined)
                        ? mapSimpleScopesToPermissions(input.readScope, input.downloadScope)
                        : null;
                    let savedAsset: { assetFile: string; sha256: string; size: number } | undefined;
                    if (input.kind === 'hosted_html' && htmlPayload) {
                        savedAsset = saveNativeHtmlAsset(htmlPayload.bytes);
                    }
                    const ts = now();
                    let updatedRec;
                    try {
                        updatedRec = nativeStore.updateResource(
                            input.resourceId,
                            {
                                expectedRevision: baselineRevision,
                                forceOverwrite: input.forceOverwrite,
                                ...(input.name !== undefined ? { name: input.name } : {}),
                                ...(input.project !== undefined ? { project: input.project } : {}),
                                ...(input.type !== undefined ? { type: input.type } : {}),
                                ...(input.description !== undefined ? { description: input.description } : {}),
                                ...(input.background !== undefined ? { background: input.background } : {}),
                                ...(input.conclusion !== undefined ? { conclusion: input.conclusion } : {}),
                                ...(input.submittedToExecutive !== undefined ? { submittedToExecutive: input.submittedToExecutive } : {}),
                                ...(input.kind === 'link' && normalizedUrl ? { url: normalizedUrl } : {}),
                                ...(savedAsset ? {
                                    assetFile: savedAsset.assetFile,
                                    filename: htmlPayload?.filename,
                                    sha256: savedAsset.sha256,
                                    size: savedAsset.size,
                                } : {}),
                                ...(input.accountRequired !== undefined ? { accountRequired: input.accountRequired } : {}),
                                ...(input.lanOnly !== undefined ? { lanOnly: input.lanOnly } : {}),
                                ...(permPatch ? {
                                    inheritPermissions: permPatch.inheritPermissions,
                                    ...(permPatch.permissions ? { permissions: permPatch.permissions } : {}),
                                } : {}),
                                ...(input.versionLabel !== undefined ? { versionLabel: input.versionLabel } : {}),
                                ...(input.changeNote !== undefined ? { changeNote: input.changeNote } : {}),
                            },
                            { ...viewer, displayName: actor.displayName },
                            ts,
                        );
                    } catch (updateErr) {
                        if (savedAsset?.assetFile) {
                            nativeStore.cleanupAssetIfUnreferenced(savedAsset.assetFile);
                        }
                        throw updateErr;
                    }
                    const pendingRevisionChanged = wasPendingBefore && updatedRec.reviewStatus === 'pending' && prevEditRevisionBefore !== null && prevEditRevisionBefore !== updatedRec.editRevision;
                    if ((!wasPendingBefore || pendingRevisionChanged) && updatedRec.reviewStatus === 'pending' && deps.onResourcePendingReview) {
                        void Promise.resolve(deps.onResourcePendingReview({
                            resourceId: updatedRec.id,
                            resourceName: updatedRec.name,
                            project: updatedRec.project,
                            type: updatedRec.type,
                            authorAccountId: updatedRec.createdBy,
                            authorName: updatedRec.createdByName,
                            summary: updatedRec.changeNote || updatedRec.conclusion || updatedRec.description || '',
                            versionLabel: updatedRec.versionLabel,
                            editRevision: updatedRec.editRevision,
                            superseded: pendingRevisionChanged,
                            reviewerAccountIds: [updatedRec.createdBy],
                        })).catch(() => {});
                    }
                    if (input.topicId) {
                        try {
                            nativeStore.upsertTopicItem(input.topicId, { resourceId: updatedRec.id }, toViewerContext(actor), ts);
                        } catch {
                            // Keep updated resource if topic attachment is rejected
                        }
                    }
                    const latest = (existing ? store.findById(actor.id, existing.id) : null)
                        ?? store.findByResourceId(actor.id, updatedRec.id)
                        ?? existing;
                    const targetKey = latest?.targetKey ?? (
                        input.kind === 'hosted_html'
                            ? (input.sourceAssetId ? `file:${input.sourceAssetId}` : `file_name:${normalizeTargetFilename(htmlPayload?.filename ?? updatedRec.filename)}`)
                            : `url:${normalizeUrlCompareKey(normalizedUrl ?? updatedRec.url)}`
                    );
                    const publication = store.upsertPublication({
                        id: latest?.id ?? makePublicationId(),
                        accountId: actor.id,
                        sessionId: input.sessionId,
                        messageId: input.messageId,
                        targetKey,
                        kind: input.kind,
                        resourceId: updatedRec.id,
                        resourceUrl: updatedRec.url,
                        name: updatedRec.name,
                        project: updatedRec.project,
                        type: updatedRec.type,
                        description: updatedRec.description,
                        ...(updatedRec.filename ? { filename: updatedRec.filename } : {}),
                        ...(input.sourceAssetId || latest?.sourceAssetId ? { sourceAssetId: input.sourceAssetId ?? latest?.sourceAssetId } : {}),
                        ...(updatedRec.sha256 ? { sha256: updatedRec.sha256 } : {}),
                        ...(updatedRec.size !== undefined ? { size: updatedRec.size } : {}),
                        lastKnownRevision: updatedRec.editRevision,
                        ...(input.accountRequired !== undefined
                            ? { accountRequired: input.accountRequired }
                            : latest?.accountRequired !== undefined
                                ? { accountRequired: latest.accountRequired }
                                : {}),
                        ...(input.lanOnly !== undefined
                            ? { lanOnly: input.lanOnly }
                            : latest?.lanOnly !== undefined
                                ? { lanOnly: latest.lanOnly }
                                : {}),
                        ...(input.topicId !== undefined
                            ? (input.topicId ? { topicId: input.topicId } : {})
                            : latest?.topicId
                                ? { topicId: latest.topicId }
                                : {}),
                        ...(input.topicId !== undefined
                            ? (input.topicId && input.topicName ? { topicName: input.topicName } : {})
                            : latest?.topicName
                                ? { topicName: latest.topicName }
                                : {}),
                        ...(input.readScope !== undefined
                            ? (input.readScope ? { readScope: input.readScope } : {})
                            : latest?.readScope
                                ? { readScope: latest.readScope }
                                : {}),
                        ...(input.downloadScope !== undefined
                            ? (input.downloadScope ? { downloadScope: input.downloadScope } : {})
                            : latest?.downloadScope
                                ? { downloadScope: latest.downloadScope }
                                : {}),
                        autoSyncEnabled: input.kind === 'hosted_html'
                            ? (input.autoSyncEnabled ?? latest?.autoSyncEnabled ?? false)
                            : false,
                        createdAt: latest?.createdAt ?? ts,
                        updatedAt: ts,
                        lastSyncedAt: ts,
                        lastSyncStatus: 'ok',
                        history: [
                            {
                                action: 'update',
                                at: ts,
                                revision: updatedRec.editRevision,
                                ...(updatedRec.sha256 ? { sha256: updatedRec.sha256 } : {}),
                                messageId: input.messageId,
                            },
                            ...(latest?.history ?? []),
                        ],
                    });
                    return {
                        status: 200,
                        body: {
                            publication,
                            resource: updatedRec,
                        },
                    };
                }

                const { cfg, identity } = auth;
                const client = getClient(cfg);

                // Always inspect live upstream revision before mutating so concurrent edits are never silently overwritten.
                const live = await client.getResource(identity, input.resourceId);
                const liveRevision = live.resource.editRevision ?? '';
                if (!liveRevision) {
                    throw new ResourceHubClientError(502, 'missing_live_revision', '资源中心未返回当前版本校验码，请稍后重试');
                }
                const baselineRevision = (input.expectedRevision?.trim() || existing?.lastKnownRevision || '').trim();
                const forceStillStale = input.forceOverwrite === true
                    && Boolean(input.expectedRevision?.trim())
                    && input.expectedRevision!.trim() !== liveRevision;
                if (((!baselineRevision || baselineRevision !== liveRevision) && input.forceOverwrite !== true) || forceStillStale) {
                    throw new ResourceHubClientError(
                        409,
                        'revision_conflict',
                        '线上版本已被其他人修改，请核对当前线上信息后再决定是否覆盖',
                        {
                            liveRevision,
                            expectedRevision: baselineRevision,
                            liveResource: {
                                id: live.resource.id,
                                name: live.resource.name,
                                project: live.resource.project,
                                type: live.resource.type,
                                owner: live.resource.owner,
                                description: live.resource.description,
                                url: live.resource.url,
                                updated: live.resource.updated,
                                hosted: live.resource.hosted,
                                filename: live.filename,
                                sha256: live.sha256,
                                size: live.size,
                            },
                        },
                    );
                }

                const changes = {
                    ...(input.name !== undefined ? { name: input.name } : {}),
                    ...(input.project !== undefined ? { project: input.project } : {}),
                    ...(input.type !== undefined ? { type: input.type } : {}),
                    ...(input.description !== undefined ? { description: input.description } : {}),
                    ...(input.kind === 'link' && normalizedUrl ? { url: normalizedUrl } : {}),
                    ...(input.accountRequired !== undefined ? { accountRequired: input.accountRequired } : {}),
                    ...(input.lanOnly !== undefined ? { lanOnly: input.lanOnly } : {}),
                    ...(input.topicId !== undefined ? { topicId: input.topicId } : {}),
                    ...(input.readScope !== undefined ? { readScope: input.readScope } : {}),
                    ...(input.downloadScope !== undefined ? { downloadScope: input.downloadScope } : {}),
                };

                let remote: ResourceHubRemoteRecord;
                let nextRevision = '';
                let sha256 = existing?.sha256 ?? live.sha256;
                let size = existing?.size ?? live.size;

                if (input.kind === 'hosted_html' && htmlPayload) {
                    const res = await client.replaceHostedHtml(identity, {
                        id: input.resourceId,
                        revision: liveRevision,
                        filename: htmlPayload.filename,
                        htmlBytes: htmlPayload.bytes,
                        changes,
                    });
                    remote = res.resource;
                    nextRevision = res.revision || remote.editRevision || '';
                    sha256 = res.sha256;
                    size = res.size;
                } else {
                    const res = await client.updateResource(identity, {
                        id: input.resourceId,
                        revision: liveRevision,
                        changes,
                    });
                    remote = res.resource;
                    nextRevision = remote.editRevision || '';
                }

                if (!nextRevision) {
                    try {
                        const verified = await client.getResource(identity, remote.id);
                        remote = verified.resource;
                        nextRevision = verified.resource.editRevision ?? '';
                    } catch {
                        // ignore
                    }
                }

                const ts = now();
                // Re-read latest persisted state right before writing so an auto-sync toggle made during upload is preserved.
                const latest = (existing ? store.findById(actor.id, existing.id) : null)
                    ?? store.findByResourceId(actor.id, remote.id)
                    ?? existing;
                const targetKey = latest?.targetKey ?? (
                    input.kind === 'hosted_html'
                        ? (input.sourceAssetId ? `file:${input.sourceAssetId}` : `file_name:${normalizeTargetFilename(htmlPayload?.filename ?? live.filename)}`)
                        : `url:${normalizeUrlCompareKey(normalizedUrl ?? remote.url)}`
                );
                const publication = store.upsertPublication({
                    id: latest?.id ?? makePublicationId(),
                    accountId: actor.id,
                    sessionId: input.sessionId,
                    messageId: input.messageId,
                    targetKey,
                    kind: input.kind,
                    resourceId: remote.id,
                    resourceUrl: remote.url || latest?.resourceUrl || normalizedUrl || cfg.webUrl,
                    name: remote.name || input.name || latest?.name || live.resource.name,
                    project: remote.project || input.project || latest?.project || live.resource.project,
                    type: remote.type || input.type || latest?.type || live.resource.type,
                    description: remote.description ?? input.description ?? latest?.description ?? '',
                    ...(htmlPayload?.filename || latest?.filename || live.filename
                        ? { filename: htmlPayload?.filename ?? latest?.filename ?? live.filename }
                        : {}),
                    ...(input.sourceAssetId || latest?.sourceAssetId
                        ? { sourceAssetId: input.sourceAssetId ?? latest?.sourceAssetId }
                        : {}),
                    ...(sha256 ? { sha256 } : {}),
                    ...(size !== undefined ? { size } : {}),
                    lastKnownRevision: nextRevision,
                    ...(input.accountRequired !== undefined
                        ? { accountRequired: input.accountRequired }
                        : latest?.accountRequired !== undefined
                            ? { accountRequired: latest.accountRequired }
                            : {}),
                    ...(input.lanOnly !== undefined
                        ? { lanOnly: input.lanOnly }
                        : latest?.lanOnly !== undefined
                            ? { lanOnly: latest.lanOnly }
                            : {}),
                    ...(input.topicId !== undefined
                        ? (input.topicId ? { topicId: input.topicId } : {})
                        : latest?.topicId
                            ? { topicId: latest.topicId }
                            : {}),
                    ...(input.topicId !== undefined
                        ? (input.topicId && input.topicName ? { topicName: input.topicName } : {})
                        : latest?.topicName
                            ? { topicName: latest.topicName }
                            : {}),
                    ...(input.readScope !== undefined
                        ? (input.readScope ? { readScope: input.readScope } : {})
                        : latest?.readScope
                            ? { readScope: latest.readScope }
                            : {}),
                    ...(input.downloadScope !== undefined
                        ? (input.downloadScope ? { downloadScope: input.downloadScope } : {})
                        : latest?.downloadScope
                            ? { downloadScope: latest.downloadScope }
                            : {}),
                    autoSyncEnabled: input.kind === 'hosted_html'
                        ? (input.autoSyncEnabled ?? latest?.autoSyncEnabled ?? false)
                        : false,
                    createdAt: latest?.createdAt ?? ts,
                    updatedAt: ts,
                    lastSyncedAt: ts,
                    lastSyncStatus: 'ok',
                    history: [
                        {
                            action: 'update',
                            at: ts,
                            revision: nextRevision,
                            ...(sha256 ? { sha256 } : {}),
                            messageId: input.messageId,
                        },
                        ...(latest?.history ?? []),
                    ],
                });

                return {
                    status: 200,
                    body: {
                        publication,
                        resource: remote,
                    },
                };
                }),
            ),
        );
    });

    // 6. Toggle single-report auto-sync (Web/Device-only!)
    app.patch('/v1/lmc/resource-hub/publications/:id/auto-sync', async (req, reply) => {
        const auth = await authenticate(req, reply);
        if (!auth) return;
        const params = req.params as { id?: string };
        const pubId = typeof params?.id === 'string' ? params.id.trim() : '';
        const parsed = AutoSyncToggleBodySchema.safeParse(req.body ?? {});
        if (!pubId || !parsed.success) {
            return reply.code(400).send({ error: 'invalid_request', message: '开关参数无效' });
        }
        try {
            assertStoreReadable();
        } catch (err) {
            return handleError(reply, err);
        }
        const existing = store.findById(auth.actor.id, pubId);
        if (!existing) {
            return reply.code(404).send({ error: 'publication_not_found', message: '未找到对应的资源发布记录' });
        }
        if (existing.kind !== 'hosted_html') {
            return reply.code(400).send({ error: 'auto_sync_html_only', message: '仅托管 HTML 报告支持定稿自动更新' });
        }
        const updated = store.setAutoSync(auth.actor.id, pubId, parsed.data.enabled, now());
        return reply.send({ publication: updated });
    });

    // 7. Single-report finalized auto-sync (callable by bound session ONLY when autoSyncEnabled=true & stage==='final')
    app.post('/v1/lmc/resource-hub/auto-sync-report', { bodyLimit: MAX_UPLOAD_BODY_LIMIT }, async (req, reply) => {
        const auth = await authenticate(req, reply, { allowSessionToken: true });
        if (!auth) return;
        const parsed = AutoSyncReportBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: 'invalid_request', message: '自动更新参数无效' });
        }
        const { actor } = auth;
        const input = parsed.data;
        if (input.stage !== 'final') {
            return reply.code(400).send({ error: 'draft_not_synced', message: '草稿和预览状态不触发自动更新，仅定稿后同步' });
        }
        // Session token must stay scoped to its own session if sessionId is bound on token.
        if (actor.tokenKind === 'session' && actor.sessionId && actor.sessionId !== input.sessionId) {
            return reply.code(403).send({ error: 'session_mismatch', message: '会话令牌只能同步当前会话已绑定的报告' });
        }
        const owns = await deps.verifySessionOwner(actor.id, input.sessionId).catch(() => false);
        if (!owns) {
            return reply.code(403).send({ error: 'session_forbidden', message: '无权同步该会话的报告' });
        }

        try {
            assertStoreReadable();
        } catch (err) {
            return handleError(reply, err);
        }
        const initialExisting = store.findById(actor.id, input.publicationId);
        if (!initialExisting || initialExisting.sessionId !== input.sessionId) {
            return reply.code(404).send({ error: 'publication_not_found', message: '未找到当前会话对应的已发布报告绑定' });
        }
        if (initialExisting.kind !== 'hosted_html' || !initialExisting.autoSyncEnabled) {
            return reply.code(403).send({ error: 'auto_sync_disabled', message: '该报告未开启定稿自动更新，请由用户在界面手动点击更新' });
        }

        let htmlPayload: { filename: string; bytes: Buffer; sha256: string };
        try {
            const maxHtmlBytes = auth.mode === 'native' ? MAX_NATIVE_HTML_BYTES : auth.cfg.maxHtmlBytes;
            htmlPayload = decodeValidatedHtml(input.filename, input.htmlBase64, maxHtmlBytes);
        } catch (err) {
            return handleError(reply, err);
        }

        const lockKey = auth.mode === 'native' ? `native:${initialExisting.resourceId}` : `${actor.id}:${initialExisting.resourceId}`;
        try {
            const res = await withUploadSlot(actor.id, () =>
                withResourceLock(lockKey, async () => {
                assertStoreReadable();
                // Re-read inside the per-resource lock so back-to-back auto-syncs see the latest revision & toggle state.
                const existing = store.findById(actor.id, input.publicationId);
                if (!existing || existing.sessionId !== input.sessionId) {
                    throw new ResourceHubClientError(404, 'publication_not_found', '未找到当前会话对应的已发布报告绑定');
                }
                if (existing.kind !== 'hosted_html' || !existing.autoSyncEnabled) {
                    throw new ResourceHubClientError(403, 'auto_sync_disabled', '该报告未开启定稿自动更新，请由用户在界面手动点击更新');
                }

                const pauseAndAlertConflict = async (liveRev: string): Promise<never> => {
                    store.recordSyncStatus(
                        actor.id,
                        existing.id,
                        'conflict',
                        '线上版本已被他人修改，自动更新已暂停等待人工确认',
                        now(),
                        { disableAutoSync: true },
                    );
                    if (deps.onAutoSyncConflict) {
                        await Promise.resolve(deps.onAutoSyncConflict({
                            accountId: actor.id,
                            sessionId: existing.sessionId,
                            publicationId: existing.id,
                            resourceName: existing.name,
                            resourceUrl: existing.resourceUrl,
                        })).catch(() => {});
                    }
                    throw new ResourceHubClientError(
                        409,
                        'revision_conflict',
                        '线上版本已被其他人修改，自动更新已暂停，请在界面确认后再手动覆盖',
                        { liveRevision: liveRev, expectedRevision: existing.lastKnownRevision },
                    );
                };

                if (auth.mode === 'native') {
                    nativeStore.assertReadable();
                    const viewer = toViewerContext(actor);
                    const found = nativeStore.getResourceForViewer(existing.resourceId, viewer);
                    if (!found || !found.record.hosted || !found.client.canEdit) {
                        throw new ResourceHubClientError(404, 'resource_not_found', '目标托管报告不存在或已无编辑权限');
                    }
                    if (found.record.archived) {
                        throw new ResourceHubClientError(409, 'resource_archived', '目标报告已归档，请取消归档后再同步更新');
                    }
                    const liveRevision = found.record.editRevision;
                    if (!liveRevision || !existing.lastKnownRevision || liveRevision !== existing.lastKnownRevision) {
                        return await pauseAndAlertConflict(liveRevision);
                    }
                    if (existing.sha256 && existing.sha256 === htmlPayload.sha256 && !input.name && !input.description && !input.versionLabel && !input.changeNote) {
                        return { publication: existing, skipped: true };
                    }
                    const wasPendingBefore = (found.record.reviewStatus ?? 'approved') === 'pending';
                    const savedAsset = saveNativeHtmlAsset(htmlPayload.bytes);
                    const ts = now();
                    let updatedRec;
                    try {
                        updatedRec = nativeStore.updateResource(
                            existing.resourceId,
                            {
                                expectedRevision: liveRevision,
                                ...(input.name ? { name: input.name } : {}),
                                ...(input.description !== undefined ? { description: input.description } : {}),
                                ...(input.versionLabel !== undefined ? { versionLabel: input.versionLabel } : {}),
                                ...(input.changeNote !== undefined ? { changeNote: input.changeNote } : {}),
                                assetFile: savedAsset.assetFile,
                                filename: htmlPayload.filename,
                                sha256: savedAsset.sha256,
                                size: savedAsset.size,
                                requireOwnerReview: true,
                            },
                            { ...viewer, displayName: actor.displayName },
                            ts,
                        );
                    } catch (updateErr) {
                        nativeStore.cleanupAssetIfUnreferenced(savedAsset.assetFile);
                        if (updateErr instanceof AccessError && updateErr.status === 409) {
                            return await pauseAndAlertConflict('');
                        }
                        throw updateErr;
                    }
                    const pendingRevisionChanged = wasPendingBefore && updatedRec.reviewStatus === 'pending' && liveRevision !== updatedRec.editRevision;
                    if ((!wasPendingBefore || pendingRevisionChanged) && updatedRec.reviewStatus === 'pending' && deps.onResourcePendingReview) {
                        void Promise.resolve(deps.onResourcePendingReview({
                            resourceId: updatedRec.id,
                            resourceName: updatedRec.name,
                            project: updatedRec.project,
                            type: updatedRec.type,
                            authorAccountId: updatedRec.createdBy,
                            authorName: updatedRec.createdByName,
                            summary: updatedRec.changeNote || updatedRec.conclusion || updatedRec.description || '',
                            versionLabel: updatedRec.versionLabel,
                            editRevision: updatedRec.editRevision,
                            superseded: pendingRevisionChanged,
                            reviewerAccountIds: [updatedRec.createdBy],
                        })).catch(() => {});
                    }
                    const latest = store.findById(actor.id, existing.id) ?? existing;
                    const updated: ResourceHubPublication = store.upsertPublication({
                        ...latest,
                        messageId: input.messageId ?? latest.messageId,
                        name: updatedRec.name,
                        description: updatedRec.description,
                        filename: htmlPayload.filename,
                        ...(input.sourceAssetId ? { sourceAssetId: input.sourceAssetId } : {}),
                        sha256: savedAsset.sha256,
                        size: savedAsset.size,
                        lastKnownRevision: updatedRec.editRevision,
                        autoSyncEnabled: latest.autoSyncEnabled,
                        updatedAt: ts,
                        lastSyncedAt: ts,
                        lastSyncStatus: 'ok',
                        lastSyncNote: undefined,
                        history: [
                            {
                                action: 'auto_sync',
                                at: ts,
                                revision: updatedRec.editRevision,
                                sha256: savedAsset.sha256,
                                ...(input.messageId ? { messageId: input.messageId } : {}),
                            },
                            ...latest.history,
                        ],
                    });
                    return { publication: updated, skipped: false };
                }

                const { cfg, identity } = auth;
                const client = getClient(cfg);

                const live = await client.getResource(identity, existing.resourceId);
                const liveRevision = live.resource.editRevision ?? '';
                // Fail closed when either live revision or local baseline revision is missing or mismatched.
                if (!liveRevision || !existing.lastKnownRevision || liveRevision !== existing.lastKnownRevision) {
                    return await pauseAndAlertConflict(liveRevision);
                }

                // Skip redundant write when content SHA-256 and metadata are identical.
                if (existing.sha256 && existing.sha256 === htmlPayload.sha256 && !input.name && !input.description) {
                    return { publication: existing, skipped: true };
                }

                let replaced: Awaited<ReturnType<typeof client.replaceHostedHtml>>;
                try {
                    replaced = await client.replaceHostedHtml(identity, {
                        id: existing.resourceId,
                        revision: liveRevision,
                        filename: htmlPayload.filename,
                        htmlBytes: htmlPayload.bytes,
                        changes: {
                            ...(input.name ? { name: input.name } : {}),
                            ...(input.description !== undefined ? { description: input.description } : {}),
                        },
                    });
                } catch (err) {
                    if (
                        err instanceof ResourceHubClientError
                        && err.status === 409
                        && err.code !== 'upstream_duplicate'
                    ) {
                        return await pauseAndAlertConflict('');
                    }
                    throw err;
                }
                let nextRevision = replaced.revision || replaced.resource.editRevision || '';
                let finalRemote = replaced.resource;
                if (!nextRevision) {
                    try {
                        const verified = await client.getResource(identity, existing.resourceId);
                        finalRemote = verified.resource;
                        nextRevision = verified.resource.editRevision ?? '';
                    } catch {
                        // Leave empty -> next auto-sync fails closed and asks user to confirm
                    }
                }
                const ts = now();
                // Re-read immediately before upsert so turning autoSyncEnabled off mid-upload is never undone.
                const latest = store.findById(actor.id, existing.id) ?? existing;
                const updated: ResourceHubPublication = store.upsertPublication({
                    ...latest,
                    messageId: input.messageId ?? latest.messageId,
                    name: finalRemote.name || input.name || latest.name,
                    description: finalRemote.description ?? input.description ?? latest.description,
                    filename: htmlPayload.filename,
                    ...(input.sourceAssetId ? { sourceAssetId: input.sourceAssetId } : {}),
                    sha256: replaced.sha256,
                    size: replaced.size,
                    lastKnownRevision: nextRevision,
                    autoSyncEnabled: latest.autoSyncEnabled,
                    updatedAt: ts,
                    lastSyncedAt: ts,
                    lastSyncStatus: 'ok',
                    lastSyncNote: undefined,
                    history: [
                        {
                            action: 'auto_sync',
                            at: ts,
                            revision: nextRevision,
                            sha256: replaced.sha256,
                            ...(input.messageId ? { messageId: input.messageId } : {}),
                        },
                        ...latest.history,
                    ],
                });
                return { publication: updated, skipped: false };
                }),
            );
            return reply.send(res);
        } catch (err) {
            return handleError(reply, err);
        }
    });

    // 8. Browser SSO ticket launch (Web/Device-only; validates same-origin against configured Resource Hub)
    app.post('/v1/lmc/resource-hub/sso-launch', async (req, reply) => {
        const auth = await authenticate(req, reply);
        if (!auth) return;
        const parsed = SsoLaunchBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: 'invalid_request', message: '目标链接无效' });
        }
        if (auth.mode === 'native') {
            const target = parsed.data.resourceUrl.trim();
            if (!target || /[\r\n\x00\\]/.test(target)) {
                return reply.code(400).send({ error: 'invalid_request', message: '目标链接无效' });
            }
            if (target.startsWith('/')) {
                if (target.startsWith('//')) {
                    return reply.code(400).send({ error: 'invalid_request', message: '目标链接无效' });
                }
                try {
                    const resolved = new URL(target, deps.origin);
                    if (
                        resolved.origin === deps.origin
                        && resolved.pathname.startsWith('/resources/')
                        && !resolved.pathname.startsWith('//')
                    ) {
                        return reply.send({ launchUrl: `${resolved.pathname}${resolved.search}${resolved.hash}` });
                    }
                } catch {
                    // fall through
                }
                return reply.code(400).send({ error: 'invalid_request', message: '目标链接无效' });
            }
            try {
                const u = new URL(target);
                if (
                    (u.protocol === 'http:' || u.protocol === 'https:')
                    && !u.username
                    && !u.password
                    && u.origin === deps.origin
                ) {
                    return reply.send({ launchUrl: u.href });
                }
            } catch {
                // fall through
            }
            return reply.code(400).send({ error: 'invalid_request', message: '目标链接无效' });
        }
        try {
            const client = getClient(auth.cfg);
            const res = await client.exchangeSsoLaunchUrl(auth.identity, parsed.data.resourceUrl);
            return reply.send(res);
        } catch (err) {
            return handleError(reply, err);
        }
    });

    // 9. Read-only taxonomy + visible topics list for session agents (`resource_hub_sync action="list_categories"`)
    app.get('/v1/lmc/resource-hub/taxonomy', async (req, reply) => {
        const auth = await authenticate(req, reply, { allowSessionToken: true });
        if (!auth) return;
        reply.header('Cache-Control', 'no-store');
        if (auth.mode === 'native') {
            try {
                const viewer = toViewerContext(auth.actor);
                const lib = nativeStore.getLibraryForViewer(viewer, {});
                return reply.send({
                    mode: 'native',
                    projects: lib.projects,
                    types: lib.types,
                    topics: lib.topics.map((tp) => ({ id: tp.id, name: tp.name })),
                });
            } catch (err) {
                return handleError(reply, err);
            }
        }
        return reply.send({
            mode: 'external',
            projects: auth.cfg.projects,
            types: auth.cfg.types,
            topics: [],
        });
    });

    // 10. Session-scoped agent direct creation (`resource_hub_sync action="create_link" | "create_hosted_html"`)
    app.post('/v1/lmc/resource-hub/agent/create', { bodyLimit: MAX_UPLOAD_BODY_LIMIT }, async (req, reply) => {
        const actor = await authenticateNative(req, reply, { allowSessionToken: true });
        if (!actor) return;
        if (actor.isQuickAsk) {
            return reply.code(403).send({ error: 'quick_ask_readonly', message: '决策台快问会话为只读模式，不可写入资源中心' });
        }
        const parsed = AgentCreateBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: 'invalid_request', message: '请检查名称、项目、类型或内容格式' });
        }
        const input = parsed.data;
        if (actor.tokenKind === 'session' && actor.sessionId && actor.sessionId !== input.sessionId) {
            return reply.code(403).send({ error: 'session_mismatch', message: '会话令牌只能操作当前会话' });
        }
        const owns = await deps.verifySessionOwner(actor.id, input.sessionId).catch(() => false);
        if (!owns) {
            return reply.code(403).send({ error: 'session_forbidden', message: '无权从该会话发布资源' });
        }
        let tax: { projects: string[]; types: string[] };
        try {
            tax = nativeStore.getTaxonomy();
        } catch (err) {
            return handleError(reply, err);
        }
        if (!tax.projects.includes(input.project) || !tax.types.includes(input.type)) {
            return reply.code(400).send({
                error: 'invalid_category',
                message: `项目或类型不在允许列表中。可选项目：${tax.projects.join('、')}；可选类型：${tax.types.join('、')}`,
            });
        }
        let htmlPayload: { filename: string; bytes: Buffer; sha256: string } | null = null;
        let normalizedUrl: string | null = null;
        let cleanRepoUrl: string | undefined;
        try {
            if (input.kind === 'hosted_html') {
                htmlPayload = decodeValidatedHtml(input.filename, input.htmlBase64, MAX_NATIVE_HTML_BYTES);
            } else if (input.kind === 'hosted_bundle') {
                if (!input.bundleToken) {
                    throw new ResourceHubClientError(400, 'missing_bundle_token', '请先上传项目包 ZIP 再创建静态项目');
                }
            } else if (input.kind === 'internal_app') {
                const check = validateInternalAppUpstreamUrl(input.url, { allowLoopback: deps.allowLoopbackUpstream });
                if (!check.ok) {
                    throw new ResourceHubClientError(400, check.code, check.message);
                }
                const authz = checkInternalAppTargetAuthorization(check.url, check.port, {
                    isAdmin: actor.role === 'admin' || actor.resourceHubAdmin === true,
                    allowedHostsRaw: deps.internalAppAllowedHosts,
                });
                if (!authz.ok) {
                    throw new ResourceHubClientError(authz.status, authz.code, authz.message);
                }
                normalizedUrl = check.url.href;
            } else {
                normalizedUrl = normalizeHttpUrl(input.url);
                if (!normalizedUrl) {
                    throw new ResourceHubClientError(400, 'invalid_url', '请提供有效的 HTTP(S) 网页链接');
                }
            }
            if (input.repoUrl?.trim()) {
                const r = normalizeSafeHttpUrl(input.repoUrl);
                if (!r) throw new ResourceHubClientError(400, 'invalid_repo_url', '代码仓库地址必须为有效的 HTTP(S) 链接');
                cleanRepoUrl = r;
            }
        } catch (err) {
            return handleError(reply, err);
        }

        try {
            const out = await withUploadSlot(actor.id, async () => {
                assertStoreReadable();
                nativeStore.assertReadable();
                const viewer = toViewerContext(actor);
                // Prevent duplicate link entries when an active identical URL already exists for this viewer.
                if (input.kind === 'link' && normalizedUrl) {
                    const targetKey = normalizeUrlCompareKey(normalizedUrl);
                    const lib = nativeStore.getLibraryForViewer(viewer, {});
                    const dup = lib.resources.find((r) => !r.archived && r.kind === 'link' && normalizeUrlCompareKey(r.url) === targetKey);
                    if (dup) {
                        throw new ResourceHubClientError(409, 'duplicate_resource', `资源中心已存在相同链接：${dup.name}`, {
                            existing: { id: dup.id, name: dup.name, url: dup.url, editRevision: dup.editRevision },
                        });
                    }
                }
                const permMapping = mapSimpleScopesToPermissions(input.readScope, input.downloadScope);
                const savedAsset = input.kind === 'hosted_html' && htmlPayload
                    ? saveNativeHtmlAsset(htmlPayload.bytes)
                    : undefined;
                const ts = now();
                let consumedBundle: PendingBundleUpload | null = null;
                if (input.kind === 'hosted_bundle' && input.bundleToken) {
                    consumedBundle = pendingBundles.consume(input.bundleToken, actor.id, ts);
                    if (!consumedBundle) {
                        throw new ResourceHubClientError(400, 'invalid_bundle_token', '项目包上传凭证已过期或无效，请重新上传');
                    }
                }
                let createdRec;
                try {
                    createdRec = nativeStore.createResource(
                        {
                            kind: input.kind,
                            name: input.name,
                            project: input.project,
                            type: input.type,
                            description: input.description,
                            background: input.background,
                            conclusion: input.conclusion,
                            ownerName: actor.displayName,
                            url: normalizedUrl ?? undefined,
                            repoUrl: cleanRepoUrl,
                            assetFile: savedAsset?.assetFile,
                            bundleId: consumedBundle?.bundleId,
                            bundleEntry: consumedBundle?.entryFile,
                            bundleFileCount: consumedBundle?.fileCount,
                            filename: htmlPayload?.filename ?? consumedBundle?.filename,
                            sha256: savedAsset?.sha256 ?? consumedBundle?.sha256,
                            size: savedAsset?.size ?? consumedBundle?.size,
                            accountRequired: input.accountRequired,
                            lanOnly: input.lanOnly,
                            source: 'chat',
                            inheritPermissions: permMapping.inheritPermissions,
                            permissions: permMapping.permissions,
                            topicIds: input.topicId ? [input.topicId] : undefined,
                            submittedToExecutive: input.submittedToExecutive,
                            versionLabel: input.versionLabel,
                            changeNote: input.changeNote,
                            requireOwnerReview: true,
                        },
                        { ...viewer, displayName: actor.displayName },
                        ts,
                    );
                } catch (createErr) {
                    if (savedAsset?.assetFile) {
                        nativeStore.cleanupAssetIfUnreferenced(savedAsset.assetFile);
                    }
                    if (consumedBundle?.bundleId) {
                        pendingBundles.cleanupIfUnreferenced(consumedBundle.bundleId);
                    }
                    throw createErr;
                }
                const targetKey = input.kind === 'hosted_html'
                    ? `file_name:${normalizeTargetFilename(htmlPayload?.filename)}`
                    : input.kind === 'hosted_bundle'
                        ? `bundle:${normalizeTargetFilename(consumedBundle?.filename || createdRec.name)}`
                        : `url:${normalizeUrlCompareKey(normalizedUrl ?? createdRec.url)}`;
                const publication = store.upsertPublication({
                    id: makePublicationId(),
                    accountId: actor.id,
                    sessionId: input.sessionId,
                    messageId: `mcp_${ts}`,
                    targetKey,
                    kind: input.kind,
                    resourceId: createdRec.id,
                    resourceUrl: createdRec.url,
                    name: createdRec.name,
                    project: createdRec.project,
                    type: createdRec.type,
                    description: createdRec.description,
                    ...(htmlPayload ? { filename: htmlPayload.filename } : consumedBundle ? { filename: consumedBundle.filename } : {}),
                    ...((savedAsset?.sha256 ?? consumedBundle?.sha256) ? { sha256: savedAsset?.sha256 ?? consumedBundle?.sha256 } : {}),
                    ...((savedAsset?.size ?? consumedBundle?.size) !== undefined ? { size: savedAsset?.size ?? consumedBundle?.size } : {}),
                    lastKnownRevision: createdRec.editRevision,
                    ...(input.accountRequired !== undefined ? { accountRequired: input.accountRequired } : {}),
                    ...(input.lanOnly !== undefined ? { lanOnly: input.lanOnly } : {}),
                    ...(input.topicId ? { topicId: input.topicId } : {}),
                    ...(input.readScope ? { readScope: input.readScope } : {}),
                    ...(input.downloadScope ? { downloadScope: input.downloadScope } : {}),
                    // AI sessions must never self-enable auto-sync; only explicit owner Web opt-in may enable it.
                    autoSyncEnabled: false,
                    createdAt: ts,
                    updatedAt: ts,
                    lastSyncedAt: ts,
                    lastSyncStatus: 'ok',
                    history: [
                        {
                            action: 'publish',
                            at: ts,
                            revision: createdRec.editRevision,
                            ...(savedAsset?.sha256 ? { sha256: savedAsset.sha256 } : {}),
                            messageId: `mcp_${ts}`,
                        },
                    ],
                });
                return { ok: true, created: true, resource: createdRec, publication };
            });
            if (out && typeof out === 'object' && 'resource' in out && out.resource?.reviewStatus === 'pending' && deps.onResourcePendingReview) {
                void Promise.resolve(deps.onResourcePendingReview({
                    resourceId: out.resource.id,
                    resourceName: out.resource.name,
                    project: out.resource.project,
                    type: out.resource.type,
                    authorAccountId: out.resource.createdBy,
                    authorName: out.resource.createdByName,
                    summary: out.resource.changeNote || out.resource.conclusion || out.resource.description || '',
                    versionLabel: out.resource.versionLabel,
                    editRevision: out.resource.editRevision,
                    reviewerAccountIds: [out.resource.createdBy],
                })).catch(() => {});
            }
            return reply.code(201).send(out);
        } catch (err) {
            return handleError(reply, err);
        }
    });

    // 11. Session-scoped agent in-place update (`resource_hub_sync action="update_resource"`)
    app.post('/v1/lmc/resource-hub/agent/update', { bodyLimit: MAX_UPLOAD_BODY_LIMIT }, async (req, reply) => {
        const actor = await authenticateNative(req, reply, { allowSessionToken: true });
        if (!actor) return;
        if (actor.isQuickAsk) {
            return reply.code(403).send({ error: 'quick_ask_readonly', message: '决策台快问会话为只读模式，不可修改资源中心' });
        }
        const parsed = AgentUpdateBodySchema.safeParse(req.body ?? {});
        if (!parsed.success) {
            return reply.code(400).send({ error: 'invalid_request', message: '更新参数无效，请提供 resourceId 与 expectedRevision' });
        }
        const input = parsed.data;
        if (actor.tokenKind === 'session' && actor.sessionId && actor.sessionId !== input.sessionId) {
            return reply.code(403).send({ error: 'session_mismatch', message: '会话令牌只能操作当前会话' });
        }
        const owns = await deps.verifySessionOwner(actor.id, input.sessionId).catch(() => false);
        if (!owns) {
            return reply.code(403).send({ error: 'session_forbidden', message: '无权从该会话修改资源' });
        }
        let htmlPayload: { filename: string; bytes: Buffer; sha256: string } | null = null;
        let normalizedUrl: string | undefined;
        let cleanRepoUrl: string | null | undefined;
        try {
            if (input.htmlBase64 !== undefined) {
                htmlPayload = decodeValidatedHtml(input.filename, input.htmlBase64, MAX_NATIVE_HTML_BYTES);
            }
            if (input.url !== undefined) {
                const u = normalizeHttpUrl(input.url);
                if (!u) throw new ResourceHubClientError(400, 'invalid_url', '请提供有效的 HTTP(S) 网页链接');
                normalizedUrl = u;
            }
            if (input.repoUrl !== undefined) {
                if (input.repoUrl === null || !input.repoUrl.trim()) {
                    cleanRepoUrl = null;
                } else {
                    const r = normalizeSafeHttpUrl(input.repoUrl);
                    if (!r) throw new ResourceHubClientError(400, 'invalid_repo_url', '代码仓库地址必须为有效的 HTTP(S) 链接');
                    cleanRepoUrl = r;
                }
            }
        } catch (err) {
            return handleError(reply, err);
        }

        const hasMutableField = input.name !== undefined
            || input.project !== undefined
            || input.type !== undefined
            || input.description !== undefined
            || input.background !== undefined
            || input.conclusion !== undefined
            || normalizedUrl !== undefined
            || cleanRepoUrl !== undefined
            || input.accountRequired !== undefined
            || input.lanOnly !== undefined
            || input.versionLabel !== undefined
            || input.changeNote !== undefined
            || htmlPayload !== null
            || input.bundleToken !== undefined;
        if (!hasMutableField) {
            return reply.code(400).send({ error: 'empty_update', message: '请至少提供一个需要修改的字段、HTML 或项目包文件' });
        }

        try {
            const out = await withUploadSlot(actor.id, () =>
                withResourceLock(`native:${input.resourceId}`, async () => {
                    nativeStore.assertReadable();
                    const tax = nativeStore.getTaxonomy();
                    if (input.project !== undefined && !tax.projects.includes(input.project)) {
                        throw new ResourceHubClientError(400, 'invalid_category', `所选项目不在允许列表中：${tax.projects.join('、')}`);
                    }
                    if (input.type !== undefined && !tax.types.includes(input.type)) {
                        throw new ResourceHubClientError(400, 'invalid_category', `所选类型不在允许列表中：${tax.types.join('、')}`);
                    }
                    const viewer = toViewerContext(actor);
                    const found = nativeStore.getResourceForViewer(input.resourceId, viewer);
                    if (!found) {
                        throw new ResourceHubClientError(404, 'resource_not_found', '找不到目标资源');
                    }
                    if (!found.client.canEdit) {
                        throw new ResourceHubClientError(403, 'resource_forbidden', '无权修改该资源');
                    }
                    if (found.record.editRevision !== input.expectedRevision) {
                        throw new ResourceHubClientError(409, 'revision_conflict', '线上版本已更新，请先重新读取最新版本再提交修改', {
                            liveRevision: found.record.editRevision,
                            expectedRevision: input.expectedRevision,
                        });
                    }
                    if (htmlPayload && !found.record.hosted) {
                        throw new ResourceHubClientError(400, 'not_hosted_html', '该条目不是托管 HTML 报告，不支持替换 HTML 文件');
                    }
                    if (input.bundleToken && found.record.kind !== 'hosted_bundle') {
                        throw new ResourceHubClientError(400, 'not_hosted_bundle', '该条目不是静态项目包，不支持替换 ZIP 项目包');
                    }
                    if (normalizedUrl !== undefined && found.record.kind === 'internal_app') {
                        const check = validateInternalAppUpstreamUrl(normalizedUrl, { allowLoopback: deps.allowLoopbackUpstream });
                        if (!check.ok) throw new ResourceHubClientError(400, check.code, check.message);
                        const authz = checkInternalAppTargetAuthorization(check.url, check.port, {
                            isAdmin: actor.role === 'admin' || actor.resourceHubAdmin === true,
                            allowedHostsRaw: deps.internalAppAllowedHosts,
                        });
                        if (!authz.ok) throw new ResourceHubClientError(authz.status, authz.code, authz.message);
                        normalizedUrl = check.url.href;
                    }
                    const wasPendingBefore = (found.record.reviewStatus ?? 'approved') === 'pending';
                    const prevEditRevisionBefore = found.record.editRevision;
                    const savedAsset = htmlPayload ? saveNativeHtmlAsset(htmlPayload.bytes) : undefined;
                    const ts = now();
                    let consumedBundle: PendingBundleUpload | null = null;
                    if (input.bundleToken) {
                        consumedBundle = pendingBundles.consume(input.bundleToken, actor.id, ts);
                        if (!consumedBundle) {
                            throw new ResourceHubClientError(400, 'invalid_bundle_token', '项目包上传凭证已过期或无效，请重新上传');
                        }
                    }
                    let updatedRec;
                    try {
                        updatedRec = nativeStore.updateResource(
                            input.resourceId,
                            {
                                expectedRevision: input.expectedRevision,
                                ...(input.name !== undefined ? { name: input.name } : {}),
                                ...(input.project !== undefined ? { project: input.project } : {}),
                                ...(input.type !== undefined ? { type: input.type } : {}),
                                ...(input.description !== undefined ? { description: input.description } : {}),
                                ...(input.background !== undefined ? { background: input.background ?? '' } : {}),
                                ...(input.conclusion !== undefined ? { conclusion: input.conclusion ?? '' } : {}),
                                ...(normalizedUrl !== undefined ? { url: normalizedUrl } : {}),
                                ...(cleanRepoUrl !== undefined ? { repoUrl: cleanRepoUrl } : {}),
                                ...(input.accountRequired !== undefined ? { accountRequired: input.accountRequired } : {}),
                                ...(input.lanOnly !== undefined ? { lanOnly: input.lanOnly } : {}),
                                ...(savedAsset && htmlPayload
                                    ? {
                                        assetFile: savedAsset.assetFile,
                                        filename: htmlPayload.filename,
                                        sha256: savedAsset.sha256,
                                        size: savedAsset.size,
                                    }
                                    : {}),
                                ...(consumedBundle
                                    ? {
                                        bundleId: consumedBundle.bundleId,
                                        bundleEntry: consumedBundle.entryFile,
                                        bundleFileCount: consumedBundle.fileCount,
                                        filename: consumedBundle.filename,
                                        sha256: consumedBundle.sha256,
                                        size: consumedBundle.size,
                                    }
                                    : {}),
                                ...(input.versionLabel !== undefined ? { versionLabel: input.versionLabel } : {}),
                                ...(input.changeNote !== undefined ? { changeNote: input.changeNote } : {}),
                                requireOwnerReview: true,
                            },
                            { ...viewer, displayName: actor.displayName },
                            ts,
                        );
                    } catch (updateErr) {
                        if (savedAsset?.assetFile) {
                            nativeStore.cleanupAssetIfUnreferenced(savedAsset.assetFile);
                        }
                        if (consumedBundle?.bundleId) {
                            pendingBundles.cleanupIfUnreferenced(consumedBundle.bundleId);
                        }
                        throw updateErr;
                    }
                    const pendingRevisionChanged = wasPendingBefore && updatedRec.reviewStatus === 'pending' && prevEditRevisionBefore !== updatedRec.editRevision;
                    if ((!wasPendingBefore || pendingRevisionChanged) && updatedRec.reviewStatus === 'pending' && deps.onResourcePendingReview) {
                        void Promise.resolve(deps.onResourcePendingReview({
                            resourceId: updatedRec.id,
                            resourceName: updatedRec.name,
                            project: updatedRec.project,
                            type: updatedRec.type,
                            authorAccountId: updatedRec.createdBy,
                            authorName: updatedRec.createdByName,
                            summary: updatedRec.changeNote || updatedRec.conclusion || updatedRec.description || '',
                            versionLabel: updatedRec.versionLabel,
                            editRevision: updatedRec.editRevision,
                            superseded: pendingRevisionChanged,
                            reviewerAccountIds: [updatedRec.createdBy],
                        })).catch(() => {});
                    }
                    // Keep matching session publication revision in sync when present.
                    const matchingPub = store.listByAccount(actor.id, { sessionId: input.sessionId })
                        .find((p) => p.resourceId === input.resourceId);
                    if (matchingPub) {
                        store.upsertPublication({
                            ...matchingPub,
                            name: updatedRec.name,
                            project: updatedRec.project,
                            type: updatedRec.type,
                            description: updatedRec.description,
                            resourceUrl: updatedRec.url,
                            ...(htmlPayload ? { filename: htmlPayload.filename } : {}),
                            ...(savedAsset?.sha256 ? { sha256: savedAsset.sha256 } : {}),
                            ...(savedAsset?.size !== undefined ? { size: savedAsset.size } : {}),
                            lastKnownRevision: updatedRec.editRevision,
                            updatedAt: ts,
                            lastSyncedAt: ts,
                            lastSyncStatus: 'ok',
                        });
                    }
                    return { ok: true, updated: true, resource: updatedRec };
                }),
            );
            return reply.send(out);
        } catch (err) {
            return handleError(reply, err);
        }
    });
}
