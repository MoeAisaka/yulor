import { createHash } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { AccountRole } from '../access/policy';
import type { MarketplaceRuntimeIdentity } from '../marketplace/identityToken';
import { readSessionCookies } from '../sessionCookies';
import {
    createResourceHubClient,
    ResourceHubClientError,
    type PinnedRequestImpl,
    type ResourceHubRemoteRecord,
} from './client';
import { readResourceHubConfig, type ResolvedResourceHubConfig } from './config';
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
    tokenKind: string;
    sessionId?: string | null;
    isGroupBot?: boolean;
}

export interface ResourceHubRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    loadActor: (accountId: string, tokenKind: string, extras?: unknown) => Promise<ResourceHubActor | null>;
    loadAccountIdentity: (accountId: string) => Promise<MarketplaceRuntimeIdentity | null>;
    verifySessionOwner: (accountId: string, sessionId: string) => Promise<boolean>;
    readConfig?: () => ResolvedResourceHubConfig | null;
    requestImpl?: PinnedRequestImpl;
    readSecret?: (serverName: string) => string;
    store?: typeof resourceHubStore;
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
}).strict();

const SsoLaunchBodySchema = z.object({
    resourceUrl: z.string().trim().min(1).max(2048),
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
    if (!SAFE_HTML_FILENAME_RE.test(cleanName)) {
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
    if (err instanceof ResourceHubClientError) {
        return reply.code(err.status).send({
            error: err.code,
            message: err.message,
            ...(err.detail ?? {}),
        });
    }
    const message = err instanceof Error && err.message ? err.message : '资源中心操作失败';
    return reply.code(500).send({ error: 'internal_error', message });
}

interface IdempotencyEntry {
    fingerprint: string;
    expiresAt: number;
    promise: Promise<{ status: number; body: Record<string, unknown> }>;
}

export function registerResourceHubRoutes(app: FastifyInstance, deps: ResourceHubRouteDeps): void {
    const readConfig = deps.readConfig ?? readResourceHubConfig;
    const store = deps.store ?? resourceHubStore;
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

    async function authenticate(
        req: FastifyRequest,
        reply: FastifyReply,
        opts?: { allowSessionToken?: boolean },
    ): Promise<{ actor: ResourceHubActor; cfg: ResolvedResourceHubConfig; identity: MarketplaceRuntimeIdentity } | null> {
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
        if (actor.isGroupBot) {
            reply.code(403).send({ error: 'group_session_forbidden', message: '群机器人只读会话不允许访问资源中心接口' });
            return null;
        }
        if (!opts?.allowSessionToken && actor.tokenKind === 'session') {
            reply.code(403).send({ error: 'web_or_device_required', message: '该操作需要本人在 Yulor 界面中确认执行' });
            return null;
        }
        const cfg = readConfig();
        if (!cfg) {
            reply.code(503).send({ error: 'resource_hub_not_configured', message: '当前站点尚未配置资源中心对接' });
            return null;
        }
        const identity = await deps.loadAccountIdentity(actor.id).catch(() => null);
        if (!identity) {
            reply.code(403).send({ error: 'identity_unavailable', message: '无法读取当前账号身份信息' });
            return null;
        }
        return { actor, cfg, identity };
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
            if (err instanceof ResourceHubClientError) {
                return {
                    status: err.status,
                    body: { error: err.code, message: err.message, ...(err.detail ?? {}) },
                };
            }
            return {
                status: 500,
                body: { error: 'internal_error', message: err instanceof Error ? err.message : '操作失败' },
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

    // 1. Dynamic Resource Hub configuration & capabilities (projects, types, topics, visibility, SSO)
    app.get('/v1/lmc/resource-hub/config', async (req, reply) => {
        const auth = await authenticate(req, reply);
        if (!auth) return;
        const { cfg, identity } = auth;
        const client = getClient(cfg);
        const [caps, topicsRes] = await Promise.all([
            client.inspectSchemaCapabilities(identity),
            client.listTopics(identity),
        ]);
        return reply.send({
            enabled: true,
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
        const { actor, cfg, identity } = auth;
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

        const client = getClient(cfg);
        const searchQueries: Array<{ q: string; reason: 'same_url' | 'similar_title' }> = [];
        if (input.url && normalizeHttpUrl(input.url)) {
            searchQueries.push({ q: input.url.trim(), reason: 'same_url' });
        }
        if (input.name && input.name.trim().length >= 2) {
            searchQueries.push({ q: input.name.trim().slice(0, 60), reason: 'similar_title' });
        }

        let upstreamError: string | null = null;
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
        const { actor, cfg, identity } = auth;
        const input = parsed.data;
        if (!cfg.projects.includes(input.project) || !cfg.types.includes(input.type)) {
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
                htmlPayload = decodeValidatedHtml(input.filename, input.htmlBase64, cfg.maxHtmlBytes);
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
                // Fail fast before creating any upstream resource if local persistence is unreadable.
                assertStoreReadable();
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
        const { actor, cfg, identity } = auth;
        const input = parsed.data;
        if (input.project && !cfg.projects.includes(input.project)) {
            return reply.code(400).send({ error: 'invalid_category', message: '项目不在允许列表中' });
        }
        if (input.type && !cfg.types.includes(input.type)) {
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
                htmlPayload = decodeValidatedHtml(input.filename, input.htmlBase64, cfg.maxHtmlBytes);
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

        return runIdempotent(actor.id, 'update', input.requestId, fingerprint, reply, () =>
            withUploadSlot(actor.id, () =>
                withResourceLock(`${actor.id}:${input.resourceId}`, async () => {
                assertStoreReadable();
                const client = getClient(cfg);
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
        const { actor, cfg, identity } = auth;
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
            htmlPayload = decodeValidatedHtml(input.filename, input.htmlBase64, cfg.maxHtmlBytes);
        } catch (err) {
            return handleError(reply, err);
        }

        try {
            const res = await withUploadSlot(actor.id, () =>
                withResourceLock(`${actor.id}:${initialExisting.resourceId}`, async () => {
                assertStoreReadable();
                // Re-read inside the per-resource lock so back-to-back auto-syncs see the latest revision & toggle state.
                const existing = store.findById(actor.id, input.publicationId);
                if (!existing || existing.sessionId !== input.sessionId) {
                    throw new ResourceHubClientError(404, 'publication_not_found', '未找到当前会话对应的已发布报告绑定');
                }
                if (existing.kind !== 'hosted_html' || !existing.autoSyncEnabled) {
                    throw new ResourceHubClientError(403, 'auto_sync_disabled', '该报告未开启定稿自动更新，请由用户在界面手动点击更新');
                }

                const client = getClient(cfg);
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
        try {
            const client = getClient(auth.cfg);
            const res = await client.exchangeSsoLaunchUrl(auth.identity, parsed.data.resourceUrl);
            return reply.send(res);
        } catch (err) {
            return handleError(reply, err);
        }
    });
}
