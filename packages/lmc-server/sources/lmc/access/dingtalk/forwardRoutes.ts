/**
 * Routes and orchestration for forwarding Yulor replies and E2E-decrypted files
 * directly to DingTalk colleagues (single chat) and bot-connected groups.
 *
 * Security boundaries:
 *   - Web bearer token only (`kind === 'web'`); authentication runs before probing bot config
 *     so anonymous callers cannot infer whether the company bot is enabled.
 *   - Origin header must match `deps.origin`.
 *   - Each channel requires its own grant and matching live binding. Only the company robot
 *     can enumerate colleagues or send direct messages.
 *   - `GET /receipts`, `POST /upload`, and `POST /forward` verify `canReadSession` server-side;
 *     `POST /upload` and `POST /forward` both verify `canReadFile` for every `assetId`.
 *   - `POST /upload` runs full auth, ACL, content-type, concurrency, and declared-size checks
 *     in `onRequest` BEFORE reading any stream bytes, preventing unauthenticated memory exhaustion.
 *   - Uploaded DingTalk `mediaId`s are bound to `(actorId, sessionId, channel)` via opaque
 *     short-lived `uploadToken`s (TTL 15 min) with a per-actor cap so busy users cannot evict
 *     another user's valid tokens.
 *   - Client-supplied `requestId` provides per-actor in-flight & completed idempotency so slow
 *     network retries never double-deliver messages.
 *   - Raw DingTalk `userId` (`staffId`) and admin-only `adminNote` remarks are never returned
 *     in the colleague directory; recipients are addressed by Yulor `accountId`.
 */

import { createHash, randomUUID } from 'node:crypto';
import type { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError, type AccountRole } from '../policy';
import {
    sendProactiveDmMessage,
    sendProactiveGroupMessage,
    uploadDingtalkRobotMedia,
    type DingtalkMediaFetchLike,
    type DingtalkSendResult,
} from './botReply';
import { BOT_GROUP_ID_RE } from './config';
import {
    DINGTALK_UPLOAD_MAX_FILE_BYTES,
    DINGTALK_UPLOAD_MAX_TOTAL_BYTES,
    classifyDingtalkForwardFileAsync,
    formatMarkdownForDingtalk,
    type ForwardAttachedFileMeta,
} from './forwardFormat';
import {
    dingtalkForwardStore,
    type DingtalkForwardChannel,
    type DingtalkForwardContentMode,
    type DingtalkForwardReceipt,
    type DingtalkForwardRecentTarget,
    type DingtalkForwardRecipientResult,
} from './forwardStore';

export const DINGTALK_FORWARD_MAX_RECIPIENTS = 10;
export const DINGTALK_FORWARD_MAX_FILES = 5;
export const DINGTALK_FORWARD_MAX_MARKDOWN_CHARS = 36_000;
const UPLOAD_TOKEN_TTL_MS = 15 * 60_000;
const UPLOAD_MAX_TOKENS_PER_ACTOR = 20;
const UPLOAD_LEDGER_MAX_ENTRIES = 600;
const UPLOAD_MAX_CONCURRENT = 4;
const UPLOAD_MAX_CONCURRENT_PER_ACTOR = 2;
const UPLOAD_READ_TIMEOUT_MS = 45_000;
const IDEMPOTENCY_TTL_MS = 15 * 60_000;
const IDEMPOTENCY_MAX_ENTRIES = 500;
const DELIVERY_CONCURRENCY = 3;

export type DingtalkForwardActor = {
    id: string;
    role: AccountRole;
    enabled: boolean;
    approvalPending: boolean;
    displayName: string;
    department: string | null;
    companyBotAllowed: boolean;
    personalBotAllowed: boolean;
    dingtalkUserId: string | null;
    dingtalkCorpId: string | null;
};

export type DingtalkForwardColleague = {
    accountId: string;
    username: string | null;
    displayName: string;
    department: string | null;
    avatarUrl: string | null;
    dingtalkUserId: string;
};

export type DingtalkForwardGroup = {
    conversationId: string;
    label: string;
    channel: DingtalkForwardChannel;
};

export type DingtalkForwardChannelRuntime = {
    robotCode: string;
    corpId: string | null;
    getAppToken: () => Promise<string>;
    allowGroup: boolean;
    allowedGroups: ReadonlyArray<{ conversationId: string; label: string }>;
};

export type DingtalkForwardRouteDeps = {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string } | null>;
    multiAccountEnabled: () => boolean;
    fetch: DingtalkMediaFetchLike;
    /** Active company robot runtime, or null when DingTalk login / company robot is off. */
    companyChannel: () => DingtalkForwardChannelRuntime | null;
    /** Active personal robot runtime for this actor, or null when off / not permitted. */
    personalChannel?: (accountId: string) => Promise<DingtalkForwardChannelRuntime | null>;
    loadActor: (accountId: string, corpId: string | null) => Promise<DingtalkForwardActor | null>;
    /** Enabled, non-pending colleagues with active non-offboarded DingTalk bindings in `corpId`. */
    listColleagues: (corpId: string) => Promise<DingtalkForwardColleague[]>;
    canReadSession: (accountId: string, sessionId: string) => Promise<boolean>;
    canReadFile: (accountId: string, assetId: string) => Promise<boolean>;
    audit: (entry: { actorId: string; targetId: string; action: string; after?: Record<string, unknown> }) => Promise<void>;
    store?: typeof dingtalkForwardStore;
    now?: () => number;
    log?: (message: string) => void;
};

type UploadedMediaRecord = {
    token: string;
    actorId: string;
    sessionId: string;
    channel: DingtalkForwardChannel;
    robotCode: string;
    corpId: string | null;
    staffId: string | null;
    assetId: string | null;
    mediaId: string;
    msgKind: 'image' | 'file';
    fileName: string;
    originalName: string;
    fileType: string;
    zipped: boolean;
    size: number;
    expiresAt: number;
};

type IdempotencyRecord = {
    payloadHash: string;
    promise: Promise<DingtalkForwardReceipt>;
    expiresAt: number;
};

const safeId = z.string().min(1).max(191).regex(/^[A-Za-z0-9._:@/-]+$/);
const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const receiptsQuerySchema = z.object({
    sessionId: safeId,
    limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

const uploadQuerySchema = z.object({
    sessionId: safeId,
    name: z.string().min(1).max(200),
    assetId: z.string().regex(uuidRe).optional(),
    channel: z.enum(['company', 'personal']).default('company'),
}).strict();

const recipientSchema = z.object({
    kind: z.enum(['user', 'group']),
    id: z.string().min(1).max(191),
    channel: z.enum(['company', 'personal']).optional(),
}).strict();

const uploadRefSchema = z.object({
    uploadToken: z.string().min(8).max(128).regex(/^[A-Za-z0-9_-]+$/),
    assetId: z.string().regex(uuidRe).optional(),
}).strict();

const forwardBodySchema = z.object({
    requestId: z.string().min(8).max(128).regex(/^[A-Za-z0-9._:-]+$/).optional(),
    sessionId: safeId,
    messageId: safeId,
    contentMode: z.enum(['full', 'excerpt', 'files_only']).default('full'),
    title: z.string().max(120).optional(),
    markdown: z.string().max(DINGTALK_FORWARD_MAX_MARKDOWN_CHARS).optional(),
    note: z.string().max(500).optional(),
    recipients: z.array(recipientSchema).min(1).max(DINGTALK_FORWARD_MAX_RECIPIENTS),
    uploads: z.array(uploadRefSchema).max(DINGTALK_FORWARD_MAX_FILES * 2).optional(),
}).strict();

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
        const tooLongMarkdown = parsed.error.issues.some((issue) => issue.path[0] === 'markdown' && issue.code === 'too_big');
        if (tooLongMarkdown) {
            throw new AccessError(400, 'markdown_too_long', `转发内容超过 ${DINGTALK_FORWARD_MAX_MARKDOWN_CHARS} 字上限，请改用选中段落分段发送`);
        }
        throw new AccessError(400, 'invalid_input', '输入无效');
    }
    return parsed.data;
}

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : '';
}

function describeDeliveryFailure(result: DingtalkSendResult): { code: string; message: string } {
    if (result.ok) return { code: '', message: '' };
    if (result.stage === 'token') return { code: 'dingtalk_token_failed', message: '钉钉凭证获取失败，请稍后重试' };
    if (result.stage === 'network') return { code: 'dingtalk_network_error', message: '连接钉钉服务超时，请稍后重试' };
    if (result.code === 'invalid_staff') return { code: 'dingtalk_invalid_staff', message: '收件人钉钉账号无效或不在企业通讯录内' };
    if (result.code === 'flow_controlled') return { code: 'dingtalk_flow_controlled', message: '触发钉钉发送频控，请稍后重试' };
    if (result.code) {
        return {
            code: `dingtalk_${result.code}`.slice(0, 64),
            message: `钉钉返回错误（${result.code}），请确认机器人权限或群配置`,
        };
    }
    return { code: 'dingtalk_delivery_failed', message: '钉钉投递失败，请稍后重试' };
}

async function readBoundedPayload(body: unknown, maxBytes: number, timeoutMs = UPLOAD_READ_TIMEOUT_MS): Promise<Buffer> {
    if (Buffer.isBuffer(body)) {
        if (body.byteLength > maxBytes) throw new AccessError(413, 'file_too_large', '单个文件不能超过 20 MB');
        return body;
    }
    if (body instanceof Uint8Array) {
        if (body.byteLength > maxBytes) throw new AccessError(413, 'file_too_large', '单个文件不能超过 20 MB');
        return Buffer.from(body.buffer, body.byteOffset, body.byteLength);
    }
    const stream = body as Readable | null | undefined;
    if (!stream || typeof stream[Symbol.asyncIterator] !== 'function') {
        throw new AccessError(400, 'invalid_input', '缺少文件内容');
    }
    const chunks: Buffer[] = [];
    let total = 0;
    let timedOut = false;
    const timer = setTimeout(() => {
        timedOut = true;
        stream.destroy?.(new Error('upload_timeout'));
    }, timeoutMs);
    timer.unref?.();
    try {
        for await (const chunk of stream) {
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
            if (buf.byteLength === 0) continue;
            total += buf.byteLength;
            if (total > maxBytes) {
                stream.destroy?.();
                throw new AccessError(413, 'file_too_large', '单个文件不能超过 20 MB');
            }
            chunks.push(buf);
        }
    } catch (error) {
        if (error instanceof AccessError) throw error;
        if (timedOut) {
            throw new AccessError(408, 'upload_timeout', '文件上传超时，请重试');
        }
        throw new AccessError(400, 'upload_interrupted', '文件上传中断，请重试');
    } finally {
        clearTimeout(timer);
    }
    return Buffer.concat(chunks, total);
}

function hashForwardPayload(body: z.infer<typeof forwardBodySchema>): string {
    const normalized = {
        sessionId: body.sessionId,
        messageId: body.messageId,
        contentMode: body.contentMode,
        title: body.title ?? '',
        markdown: body.markdown ?? '',
        note: body.note ?? '',
        recipients: body.recipients.map((r) => `${r.kind}:${r.channel ?? 'company'}:${r.id.trim()}`),
        uploads: (body.uploads ?? []).map((u) => `${u.uploadToken}:${u.assetId ?? ''}`),
    };
    return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

async function runWithConcurrency<T, R>(items: readonly T[], limit: number, worker: (item: T) => Promise<R>): Promise<R[]> {
    const results = new Array<R>(items.length);
    let cursor = 0;
    const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
        while (true) {
            const idx = cursor;
            cursor += 1;
            if (idx >= items.length) return;
            results[idx] = await worker(items[idx]);
        }
    });
    await Promise.all(runners);
    return results;
}

export function registerDingtalkForwardRoutes(app: FastifyInstance, deps: DingtalkForwardRouteDeps) {
    const store = deps.store ?? dingtalkForwardStore;
    const now = deps.now ?? Date.now;
    const log = deps.log ?? (() => {});

    const buckets = new Map<string, { count: number; until: number }>();
    const allow = (key: string, max: number) => {
        const currentNow = now();
        if (buckets.size > 5000) {
            for (const [k, v] of buckets) {
                if (v.until <= currentNow) buckets.delete(k);
            }
        }
        const bucket = buckets.get(key);
        const current = bucket && bucket.until > currentNow ? bucket : { count: 0, until: currentNow + 15 * 60_000 };
        if (current.count >= max) return false;
        current.count += 1;
        buckets.set(key, current);
        return true;
    };

    const uploadLedger = new Map<string, UploadedMediaRecord>();
    const pruneUploadsForActor = (actorId?: string) => {
        const currentNow = now();
        for (const [key, item] of uploadLedger) {
            if (item.expiresAt <= currentNow) uploadLedger.delete(key);
        }
        if (actorId) {
            const actorKeys: string[] = [];
            for (const [key, item] of uploadLedger) {
                if (item.actorId === actorId) actorKeys.push(key);
            }
            while (actorKeys.length >= UPLOAD_MAX_TOKENS_PER_ACTOR) {
                const oldest = actorKeys.shift();
                if (oldest) uploadLedger.delete(oldest);
            }
        }
        while (uploadLedger.size >= UPLOAD_LEDGER_MAX_ENTRIES) {
            const oldest = uploadLedger.keys().next().value;
            if (oldest === undefined) break;
            uploadLedger.delete(oldest);
        }
    };

    const idempotencyCache = new Map<string, IdempotencyRecord>();
    const pruneIdempotency = () => {
        const currentNow = now();
        for (const [key, entry] of idempotencyCache) {
            if (entry.expiresAt <= currentNow) idempotencyCache.delete(key);
        }
        while (idempotencyCache.size >= IDEMPOTENCY_MAX_ENTRIES) {
            const oldest = idempotencyCache.keys().next().value;
            if (oldest === undefined) break;
            idempotencyCache.delete(oldest);
        }
    };

    let activeUploads = 0;
    const activeUploadsByActor = new Map<string, number>();
    const releaseUploadSlot = (ctx?: { actor: DingtalkForwardActor; slotAcquired: boolean }) => {
        if (!ctx?.slotAcquired) return;
        ctx.slotAcquired = false;
        activeUploads = Math.max(0, activeUploads - 1);
        const remaining = (activeUploadsByActor.get(ctx.actor.id) ?? 1) - 1;
        if (remaining <= 0) activeUploadsByActor.delete(ctx.actor.id);
        else activeUploadsByActor.set(ctx.actor.id, remaining);
    };
    const uploadContextByReq = new WeakMap<
        object,
        {
            actor: DingtalkForwardActor;
            query: z.infer<typeof uploadQuerySchema>;
            channelRuntime: DingtalkForwardChannelRuntime;
            slotAcquired: boolean;
        }
    >();

    app.register(async (scope) => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'origin_invalid' });
            }
        });
        scope.addHook('onResponse', async (req) => {
            releaseUploadSlot(uploadContextByReq.get(req));
        });
        scope.setErrorHandler((error, req, reply) => {
            releaseUploadSlot(uploadContextByReq.get(req));
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '钉钉转发失败，请稍后重试', code: 'dingtalk_forward_error' });
        });

        if (scope.hasContentTypeParser('application/octet-stream')) {
            scope.removeContentTypeParser('application/octet-stream');
        }
        scope.addContentTypeParser('application/octet-stream', (_req, payload, done) => {
            done(null, payload);
        });

        const requireWebActor = async (req: FastifyRequest): Promise<{
            actor: DingtalkForwardActor;
            company: DingtalkForwardChannelRuntime | null;
            personal: DingtalkForwardChannelRuntime | null;
        }> => {
            // Authenticate BEFORE probing company bot availability so anonymous callers cannot enumerate config.
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified || verified.kind !== 'web') {
                throw new AccessError(401, 'web_required', '请使用网页账号登录');
            }
            if (!deps.multiAccountEnabled()) {
                throw new AccessError(404, 'not_enabled', '钉钉转发尚未启用');
            }
            const company = deps.companyChannel();
            const actor = await deps.loadActor(verified.userId, null);
            if (!actor || !actor.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            if (actor.role !== 'admin' && actor.approvalPending) {
                throw new AccessError(403, 'approval_pending', '账号正在等待管理员审核');
            }
            const personal = actor.personalBotAllowed && actor.dingtalkUserId
                ? await deps.personalChannel?.(actor.id).catch(() => null) : null;
            const matches = (channel?: DingtalkForwardChannelRuntime | null) =>
                channel && actor.dingtalkCorpId && channel.corpId === actor.dingtalkCorpId ? channel : null;
            // A personal app without an explicit corp is scoped to the owner's verified binding.
            const owned = personal && personal.corpId === '' ? { ...personal, corpId: actor.dingtalkCorpId } : personal;
            return { actor, company: actor.companyBotAllowed ? matches(company) : null, personal: matches(owned) };
        };

        const requireChannel = (actor: DingtalkForwardActor, kind: DingtalkForwardChannel, channel: DingtalkForwardChannelRuntime | null) => {
            if (!actor.dingtalkUserId) {
                throw new AccessError(403, 'dingtalk_not_bound', '请先在账号设置中绑定钉钉后再使用转发功能');
            }
            if (kind === 'personal' && !actor.personalBotAllowed) {
                throw new AccessError(403, 'personal_bot_not_allowed', '当前账号未开通个人钉钉机器人权限');
            }
            if (kind === 'company' && !actor.companyBotAllowed) {
                throw new AccessError(403, 'company_bot_not_allowed', '当前账号未开通企业钉钉机器人权限，请联系管理员开启');
            }
            if (!channel) throw new AccessError(409, 'bot_not_enabled', '当前通道未启用或企业绑定不匹配');
            if (kind === 'personal' && (!channel.allowGroup || !channel.allowedGroups.length))
                throw new AccessError(403, 'personal_group_not_allowed', '当前个人机器人没有已授权群聊');
            return channel;
        };

        // Large uploads and multi-part messages may outlive a policy or binding change. Validate
        // after token acquisition, immediately before each external request.
        const guardedFetch = (req: FastifyRequest, actor: DingtalkForwardActor, kind: DingtalkForwardChannel,
            expected: DingtalkForwardChannelRuntime, groupId?: string): DingtalkMediaFetchLike => async (url, init) => {
            const live = await requireWebActor(req);
            const channel = requireChannel(live.actor, kind, kind === 'company' ? live.company : live.personal);
            if (live.actor.id !== actor.id || live.actor.dingtalkUserId !== actor.dingtalkUserId
                || channel.corpId !== expected.corpId || channel.robotCode !== expected.robotCode
                || (groupId && (!channel.allowGroup || !channel.allowedGroups.some(g => g.conversationId === groupId)))) {
                throw new AccessError(403, 'forward_access_changed', '钉钉绑定或群授权已变更');
            }
            return deps.fetch(url, init);
        };

        // 1. Target picker directory (self, bound colleagues, allowlisted groups, recent recipients)
        scope.get('/v1/lmc/dingtalk/forward/targets', async (req) => {
            const { actor, company, personal } = await requireWebActor(req);
            if (!actor.dingtalkUserId) {
                return {
                    available: false,
                    unavailableCode: 'dingtalk_not_bound' as const,
                    sender: { accountId: actor.id, displayName: actor.displayName, department: actor.department, selfTarget: null },
                    colleagues: [],
                    groups: [],
                    recent: [],
                    limits: {
                        maxRecipients: DINGTALK_FORWARD_MAX_RECIPIENTS,
                        maxFiles: DINGTALK_FORWARD_MAX_FILES,
                        maxFileBytes: DINGTALK_UPLOAD_MAX_FILE_BYTES,
                        maxTotalFileBytes: DINGTALK_UPLOAD_MAX_TOTAL_BYTES,
                    },
                };
            }
            if (!company && (!personal?.allowGroup || !personal.allowedGroups.length)) {
                return {
                    available: false,
                    unavailableCode: 'company_bot_not_allowed' as const,
                    sender: { accountId: actor.id, displayName: actor.displayName, department: actor.department, selfTarget: null },
                    colleagues: [],
                    groups: [],
                    recent: [],
                    limits: {
                        maxRecipients: DINGTALK_FORWARD_MAX_RECIPIENTS,
                        maxFiles: DINGTALK_FORWARD_MAX_FILES,
                        maxFileBytes: DINGTALK_UPLOAD_MAX_FILE_BYTES,
                        maxTotalFileBytes: DINGTALK_UPLOAD_MAX_TOTAL_BYTES,
                    },
                };
            }

            const rawColleagues = company?.corpId ? await deps.listColleagues(company.corpId) : [];

            const colleagues = rawColleagues.map((c) => ({
                kind: 'user' as const,
                id: c.accountId,
                channel: 'company' as const,
                label: c.displayName.slice(0, 128),
                username: c.username,
                department: c.department,
                avatarUrl: c.avatarUrl,
                isSelf: c.accountId === actor.id,
            }));
            colleagues.sort((a, b) => {
                if (a.isSelf !== b.isSelf) return a.isSelf ? -1 : 1;
                return a.label.localeCompare(b.label, 'zh-Hans-CN');
            });

            const groups: Array<{
                kind: 'group';
                id: string;
                channel: DingtalkForwardChannel;
                label: string;
                isPersonalBot?: boolean;
            }> = [];
            const seenGroups = new Set<string>();
            if (company?.allowGroup) {
                for (const g of company.allowedGroups) {
                    const key = `company:${g.conversationId}`;
                    if (seenGroups.has(key)) continue;
                    seenGroups.add(key);
                    groups.push({
                        kind: 'group',
                        id: g.conversationId,
                        channel: 'company',
                        label: g.label.slice(0, 128),
                    });
                }
            }
            if (personal && personal.allowGroup && actor.personalBotAllowed) {
                for (const g of personal.allowedGroups) {
                    const key = `personal:${g.conversationId}`;
                    if (seenGroups.has(key)) continue;
                    seenGroups.add(key);
                    groups.push({
                        kind: 'group',
                        id: g.conversationId,
                        channel: 'personal',
                        label: g.label.slice(0, 128),
                        isPersonalBot: true,
                    });
                }
            }

            const colleagueById = new Map(colleagues.map((c) => [c.id, c]));
            const groupByKey = new Map(groups.map((g) => [`${g.channel}:${g.id}`, g]));
            const recent = store.listRecent(actor.id)
                .map((entry) => {
                    if (entry.kind === 'user') {
                        const live = colleagueById.get(entry.id);
                        if (!live) return null;
                        return {
                            kind: 'user' as const,
                            id: live.id,
                            channel: 'company' as const,
                            label: live.label,
                            department: live.department,
                            isSelf: live.isSelf,
                            lastSentAt: entry.lastSentAt,
                        };
                    }
                    const liveGroup = groupByKey.get(`${entry.channel}:${entry.id}`);
                    if (!liveGroup) return null;
                    return {
                        kind: 'group' as const,
                        id: liveGroup.id,
                        channel: liveGroup.channel,
                        label: liveGroup.label,
                        isPersonalBot: liveGroup.isPersonalBot,
                        lastSentAt: entry.lastSentAt,
                    };
                })
                .filter((item): item is NonNullable<typeof item> => item !== null);

            const selfColleague = colleagueById.get(actor.id);
            const selfTarget = !company ? null : {
                kind: 'user' as const,
                id: actor.id,
                channel: 'company' as const,
                label: (selfColleague?.label || actor.displayName).slice(0, 128),
                department: selfColleague?.department ?? actor.department,
                isSelf: true as const,
            };

            return {
                available: true,
                sender: {
                    accountId: actor.id,
                    displayName: actor.displayName.slice(0, 128),
                    department: actor.department,
                    selfTarget,
                },
                colleagues,
                groups,
                recent,
                limits: {
                    maxRecipients: DINGTALK_FORWARD_MAX_RECIPIENTS,
                    maxFiles: DINGTALK_FORWARD_MAX_FILES,
                    maxFileBytes: DINGTALK_UPLOAD_MAX_FILE_BYTES,
                    maxTotalFileBytes: DINGTALK_UPLOAD_MAX_TOTAL_BYTES,
                },
            };
        });

        // 2. Per-session receipts (strictly scoped to actor + readable session)
        scope.get('/v1/lmc/dingtalk/forward/receipts', async (req) => {
            const { actor } = await requireWebActor(req);
            const query = parseInput(receiptsQuerySchema, req.query);
            if (!(await deps.canReadSession(actor.id, query.sessionId))) {
                throw new AccessError(404, 'not_found', '会话不存在或无权访问');
            }
            return {
                receipts: store.listReceipts(actor.id, query.sessionId, query.limit ?? 100),
            };
        });

        // 3. Binary file/image upload to DingTalk media storage (pre-auth checked before body parsing!)
        scope.post('/v1/lmc/dingtalk/forward/upload', {
            bodyLimit: DINGTALK_UPLOAD_MAX_FILE_BYTES,
            onRequest: async (req) => {
                const rawCt = typeof req.headers['content-type'] === 'string'
                    ? req.headers['content-type'].split(';', 1)[0].trim().toLowerCase()
                    : '';
                if (rawCt !== 'application/octet-stream') {
                    throw new AccessError(415, 'unsupported_media_type', '请以 application/octet-stream 上传文件内容');
                }
                const declared = req.headers['content-length'];
                if (typeof declared === 'string' && /^\d+$/.test(declared) && Number(declared) > DINGTALK_UPLOAD_MAX_FILE_BYTES) {
                    throw new AccessError(413, 'file_too_large', '单个文件不能超过 20 MB');
                }
                const { actor, company, personal } = await requireWebActor(req);
                if (!allow(`dt-forward-upload:${actor.id}`, 40)) {
                    throw new AccessError(429, 'rate_limit', '文件上传过于频繁，请稍后重试');
                }
                const query = parseInput(uploadQuerySchema, req.query);
                if (!(await deps.canReadSession(actor.id, query.sessionId))) {
                    throw new AccessError(404, 'not_found', '会话不存在或无权访问');
                }
                if (query.assetId && !(await deps.canReadFile(actor.id, query.assetId))) {
                    throw new AccessError(404, 'not_found', '文件不存在或无权访问');
                }
                const channelRuntime = requireChannel(actor, query.channel, query.channel === 'company' ? company : personal);
                const actorActive = activeUploadsByActor.get(actor.id) ?? 0;
                if (activeUploads >= UPLOAD_MAX_CONCURRENT || actorActive >= UPLOAD_MAX_CONCURRENT_PER_ACTOR) {
                    throw new AccessError(429, 'upload_busy', '当前附件上传并发较高，请稍后重试');
                }
                activeUploads += 1;
                activeUploadsByActor.set(actor.id, actorActive + 1);
                uploadContextByReq.set(req, { actor, query, channelRuntime, slotAcquired: true });
            },
        }, async (req) => {
            const ctx = uploadContextByReq.get(req);
            if (!ctx) throw new AccessError(401, 'web_required', '请使用网页账号登录');
            try {
                const rawBytes = await readBoundedPayload(req.body, DINGTALK_UPLOAD_MAX_FILE_BYTES);
                if (rawBytes.byteLength === 0) {
                    throw new AccessError(400, 'empty_file', '文件内容为空，无法发送');
                }
                const classified = await classifyDingtalkForwardFileAsync(rawBytes, ctx.query.name);
                if (classified.bytes.byteLength > DINGTALK_UPLOAD_MAX_FILE_BYTES) {
                    throw new AccessError(413, 'file_too_large', '打包后的文件超过 20 MB 钉钉限制');
                }
                const uploaded = await uploadDingtalkRobotMedia(
                    { fetch: guardedFetch(req, ctx.actor, ctx.query.channel, ctx.channelRuntime), getAppToken: ctx.channelRuntime.getAppToken },
                    {
                        type: classified.uploadType,
                        fileName: classified.uploadName,
                        mimeType: classified.mimeType,
                        bytes: classified.bytes,
                    },
                );
                if (!uploaded.ok) {
                    log(`[dingtalk-forward] media upload failed stage=${uploaded.stage} status=${uploaded.status ?? '-'} code=${uploaded.code ?? '-'}`);
                    throw new AccessError(502, 'dingtalk_media_upload_failed', '上传文件到钉钉失败，请稍后重试');
                }
                pruneUploadsForActor(ctx.actor.id);
                const token = `dtu_${randomUUID().replace(/-/g, '')}`;
                const record: UploadedMediaRecord = {
                    token,
                    actorId: ctx.actor.id,
                    sessionId: ctx.query.sessionId,
                    channel: ctx.query.channel,
                    robotCode: ctx.channelRuntime.robotCode,
                    corpId: ctx.channelRuntime.corpId,
                    staffId: ctx.actor.dingtalkUserId,
                    assetId: ctx.query.assetId ?? null,
                    mediaId: uploaded.mediaId,
                    msgKind: classified.msgKind,
                    fileName: classified.uploadName,
                    originalName: classified.originalName,
                    fileType: classified.fileType,
                    zipped: classified.zipped,
                    size: classified.bytes.byteLength,
                    expiresAt: now() + UPLOAD_TOKEN_TTL_MS,
                };
                uploadLedger.set(token, record);
                return {
                    uploadToken: record.token,
                    channel: record.channel,
                    fileName: record.fileName,
                    originalName: record.originalName,
                    fileType: record.fileType,
                    msgKind: record.msgKind,
                    zipped: record.zipped,
                    size: record.size,
                };
            } finally {
                releaseUploadSlot(ctx);
            }
        });

        // 4. Execute forward to selected colleagues & groups
        scope.post('/v1/lmc/dingtalk/forward', { bodyLimit: 262_144 }, async (req) => {
            const { actor, company, personal } = await requireWebActor(req);
            const body = parseInput(forwardBodySchema, req.body);
            for (const rec of body.recipients) {
                if (rec.kind === 'user' && rec.channel === 'personal') throw new AccessError(400, 'invalid_input', '个人通道仅支持已授权群聊');
                requireChannel(actor, rec.channel ?? 'company', rec.channel === 'personal' ? personal : company);
            }

            // Reserve idempotency slot SYNCHRONOUSLY before any async checks so concurrent
            // retries with the same requestId share one execution and never double-send.
            pruneIdempotency();
            const idempKey = body.requestId ? `${actor.id}:${body.requestId}` : null;
            const payloadHash = idempKey ? hashForwardPayload(body) : '';
            if (idempKey) {
                const existing = idempotencyCache.get(idempKey);
                if (existing && existing.expiresAt > now()) {
                    if (existing.payloadHash !== payloadHash) {
                        throw new AccessError(409, 'idempotency_conflict', '相同的请求标识不能用于不同的转发内容');
                    }
                    return { receipt: await existing.promise };
                }
            }

            const executeForwardRequest = async (): Promise<DingtalkForwardReceipt> => {
                if (!allow(`dt-forward-send:${actor.id}`, 30)) {
                    throw new AccessError(429, 'rate_limit', '发送过于频繁，请稍后再试');
                }
                if (!(await deps.canReadSession(actor.id, body.sessionId))) {
                    throw new AccessError(404, 'not_found', '会话不存在或无权访问');
                }

                const dedupedRecipients: Array<{ kind: 'user' | 'group'; id: string; channel: DingtalkForwardChannel }> = [];
                const seenRecipients = new Set<string>();
                for (const rec of body.recipients) {
                    const ch: DingtalkForwardChannel = rec.kind === 'user' ? 'company' : (rec.channel ?? 'company');
                    const id = rec.id.trim();
                    if (!id) continue;
                    if (rec.kind === 'group' && !BOT_GROUP_ID_RE.test(id)) {
                        throw new AccessError(400, 'invalid_input', '群聊标识无效');
                    }
                    const key = `${rec.kind}:${ch}:${id}`;
                    if (seenRecipients.has(key)) continue;
                    seenRecipients.add(key);
                    dedupedRecipients.push({ kind: rec.kind, id, channel: ch });
                }
                if (dedupedRecipients.length === 0) {
                    throw new AccessError(400, 'invalid_input', '请至少选择一位收件人或群聊');
                }

                // Resolve & validate upload tokens scoped strictly to (actor, session), and re-verify file ACL live.
                pruneUploadsForActor();
                const currentNow = now();
                const resolvedUploads: UploadedMediaRecord[] = [];
                const seenUploadTokens = new Set<string>();
                let totalBytesCompany = 0;
                let totalBytesPersonal = 0;
                for (const ref of body.uploads ?? []) {
                    if (seenUploadTokens.has(ref.uploadToken)) continue;
                    seenUploadTokens.add(ref.uploadToken);
                    const record = uploadLedger.get(ref.uploadToken);
                    if (!record || record.expiresAt <= currentNow || record.actorId !== actor.id || record.sessionId !== body.sessionId) {
                        throw new AccessError(400, 'upload_token_invalid', '附件上传凭证已过期或无效，请重新发送');
                    }
                    const channel = record.channel === 'company' ? company : personal;
                    if (!channel || channel.robotCode !== record.robotCode || channel.corpId !== record.corpId
                        || actor.dingtalkUserId !== record.staffId)
                        throw new AccessError(400, 'upload_token_invalid', '机器人或账号绑定已变更，请重新上传');
                    if (record.assetId && !(await deps.canReadFile(actor.id, record.assetId))) {
                        throw new AccessError(404, 'not_found', '附件访问权限已变更，无法发送');
                    }
                    if (record.channel === 'company') totalBytesCompany += record.size;
                    else totalBytesPersonal += record.size;
                    resolvedUploads.push(record);
                }
                const companyUploads = resolvedUploads.filter((u) => u.channel === 'company');
                const personalUploads = resolvedUploads.filter((u) => u.channel === 'personal');
                if (companyUploads.length > DINGTALK_FORWARD_MAX_FILES || personalUploads.length > DINGTALK_FORWARD_MAX_FILES) {
                    throw new AccessError(400, 'too_many_files', `单次最多附带 ${DINGTALK_FORWARD_MAX_FILES} 个文件`);
                }
                if (totalBytesCompany > DINGTALK_UPLOAD_MAX_TOTAL_BYTES || totalBytesPersonal > DINGTALK_UPLOAD_MAX_TOTAL_BYTES) {
                    throw new AccessError(413, 'total_files_too_large', '单次转发附件总大小不能超过 30 MB');
                }

                const needsCompany = dedupedRecipients.some((r) => r.channel === 'company');
                const needsPersonal = dedupedRecipients.some((r) => r.channel === 'personal');

                // Channel upload parity guard: verify both count and file identities match across channels.
                if (resolvedUploads.length > 0) {
                    if (needsCompany && companyUploads.length === 0) {
                        throw new AccessError(400, 'missing_channel_uploads', '企业通道缺少已上传的附件，请重新发送');
                    }
                    if (needsPersonal && personalUploads.length === 0) {
                        throw new AccessError(400, 'missing_channel_uploads', '个人机器人通道缺少已上传的附件，请重新发送');
                    }
                    if (needsCompany && needsPersonal) {
                        const sig = (list: readonly UploadedMediaRecord[]) =>
                            list.map((u) => (u.assetId ? `id:${u.assetId.toLowerCase()}` : `name:${u.originalName}`)).sort().join('|');
                        if (companyUploads.length !== personalUploads.length || sig(companyUploads) !== sig(personalUploads)) {
                            throw new AccessError(400, 'missing_channel_uploads', '部分通道的附件未完整上传，请重新发送');
                        }
                    }
                }

                const markdown = (body.markdown ?? '').trim();
                const contentMode: DingtalkForwardContentMode = body.contentMode;
                if (contentMode === 'files_only') {
                    if (resolvedUploads.length === 0) {
                        throw new AccessError(400, 'invalid_input', '仅发文件模式至少需要选择一个文件');
                    }
                } else if (!markdown && resolvedUploads.length === 0) {
                    throw new AccessError(400, 'invalid_input', '转发内容不能为空');
                }

                const colleagues = needsCompany && company?.corpId ? await deps.listColleagues(company.corpId) : [];
                const colleagueById = new Map(colleagues.map((c) => [c.accountId, c]));
                const companyGroupById = new Map(
                    (company?.allowGroup ? company.allowedGroups : []).map((g) => [g.conversationId, g]),
                );
                const personalGroupById = new Map(
                    (personal && personal.allowGroup ? personal.allowedGroups : []).map((g) => [g.conversationId, g]),
                );

                const toAttachedMeta = (list: readonly UploadedMediaRecord[]): ForwardAttachedFileMeta[] =>
                    list.map((u) => ({
                        ...(u.assetId ? { assetId: u.assetId } : {}),
                        name: u.fileName,
                        originalName: u.originalName,
                        zipped: u.zipped,
                        msgKind: u.msgKind,
                        mediaId: u.mediaId,
                    }));

                const companyFormatted = needsCompany
                    ? formatMarkdownForDingtalk({
                        markdown,
                        senderName: actor.displayName,
                        senderDepartment: actor.department,
                        note: body.note ?? null,
                        title: body.title ?? null,
                        attachedFiles: toAttachedMeta(companyUploads),
                        contentMode,
                    })
                    : null;
                const personalFormatted = needsPersonal
                    ? formatMarkdownForDingtalk({
                        markdown,
                        senderName: actor.displayName,
                        senderDepartment: actor.department,
                        note: body.note ?? null,
                        title: body.title ?? null,
                        attachedFiles: toAttachedMeta(personalUploads),
                        contentMode,
                    })
                    : null;
                const primaryFormatted = companyFormatted ?? personalFormatted!;

                const deliverToRecipient = async (rec: { kind: 'user' | 'group'; id: string; channel: DingtalkForwardChannel }): Promise<DingtalkForwardRecipientResult> => {
                    const channelUploads = rec.channel === 'personal' ? personalUploads : companyUploads;
                    const formatted = rec.channel === 'personal' ? personalFormatted! : companyFormatted!;

                    if (rec.kind === 'user') {
                        if (!company) throw new AccessError(403, 'company_bot_not_allowed', '企业机器人不可用');
                        const colleague = colleagueById.get(rec.id);
                        const isSelf = rec.id === actor.id;
                        const staffId = colleague?.dingtalkUserId ?? (isSelf ? actor.dingtalkUserId : null);
                        const label = (colleague?.displayName || (isSelf ? actor.displayName : rec.id.slice(0, 12))).slice(0, 128);
                        if (!staffId) {
                            return {
                                kind: 'user',
                                id: rec.id,
                                channel: 'company',
                                label,
                                ...(isSelf ? { isSelf: true } : {}),
                                status: 'failed',
                                errorCode: 'recipient_unavailable',
                                errorMessage: '该同事未绑定钉钉或账号已停用',
                                textSent: false,
                                filesSentCount: 0,
                                filesFailedCount: channelUploads.length,
                            };
                        }

                        const embeddedSet = new Set(formatted.embeddedMediaIds);
                        const deliveredChunks: string[] = [];
                        for (const chunk of formatted.chunks) {
                            const res = await sendProactiveDmMessage(
                                { fetch: guardedFetch(req, actor, 'company', company), getAppToken: company.getAppToken },
                                {
                                    robotCode: company.robotCode,
                                    userId: staffId,
                                    msgKey: 'sampleMarkdown',
                                    msgParam: { title: formatted.title, text: chunk },
                                    // Already wrapped (or intentionally kept raw to prevent truncation) by formatMarkdownForDingtalk.
                                    wrapLinks: false,
                                },
                            );
                            if (!res.ok) {
                                const fail = describeDeliveryFailure(res);
                                const deliveredEmbeddedCount = channelUploads.filter(
                                    (f) => f.msgKind === 'image' && embeddedSet.has(f.mediaId) && deliveredChunks.some((c) => c.includes(`(${f.mediaId})`)),
                                ).length;
                                return {
                                    kind: 'user',
                                    id: rec.id,
                                    channel: 'company',
                                    label,
                                    ...(isSelf ? { isSelf: true } : {}),
                                    status: 'failed',
                                    errorCode: fail.code,
                                    errorMessage: deliveredChunks.length > 0 ? `部分正文已发送，后续分段失败（${fail.message}）` : fail.message,
                                    textSent: deliveredChunks.length > 0,
                                    filesSentCount: deliveredEmbeddedCount,
                                    filesFailedCount: channelUploads.length - deliveredEmbeddedCount,
                                };
                            }
                            deliveredChunks.push(chunk);
                        }

                        let filesSentCount = 0;
                        let filesFailedCount = 0;
                        let lastFileError: { code: string; message: string } | null = null;
                        for (const file of channelUploads) {
                            // Images already embedded via `![alt](media_id)` in `sampleMarkdown` are
                            // delivered as a single combined rich-media message without a second bubble.
                            if (file.msgKind === 'image' && embeddedSet.has(file.mediaId)) {
                                filesSentCount += 1;
                                continue;
                            }
                            const res = await sendProactiveDmMessage(
                                { fetch: guardedFetch(req, actor, 'company', company), getAppToken: company.getAppToken },
                                file.msgKind === 'image'
                                    ? {
                                        robotCode: company.robotCode,
                                        userId: staffId,
                                        msgKey: 'sampleImageMsg',
                                        msgParam: { photoURL: file.mediaId },
                                    }
                                    : {
                                        robotCode: company.robotCode,
                                        userId: staffId,
                                        msgKey: 'sampleFile',
                                        msgParam: { mediaId: file.mediaId, fileName: file.fileName, fileType: file.fileType },
                                    },
                            );
                            if (res.ok) {
                                filesSentCount += 1;
                            } else {
                                filesFailedCount += 1;
                                lastFileError = describeDeliveryFailure(res);
                            }
                        }

                        if (filesFailedCount > 0) {
                            return {
                                kind: 'user',
                                id: rec.id,
                                channel: 'company',
                                label,
                                ...(isSelf ? { isSelf: true } : {}),
                                status: 'failed',
                                errorCode: lastFileError?.code || 'partial_file_failure',
                                errorMessage: `文字已送达，但有 ${filesFailedCount} 个文件发送失败`,
                                textSent: true,
                                filesSentCount,
                                filesFailedCount,
                            };
                        }
                        return {
                            kind: 'user',
                            id: rec.id,
                            channel: 'company',
                            label,
                            ...(isSelf ? { isSelf: true } : {}),
                            status: 'sent',
                            textSent: true,
                            filesSentCount,
                            filesFailedCount: 0,
                        };
                    }

                    // Group delivery
                    const runtime = rec.channel === 'personal' ? personal : company;
                    const allowedGroup = rec.channel === 'personal'
                        ? personalGroupById.get(rec.id)
                        : companyGroupById.get(rec.id);
                    if (!runtime || !allowedGroup) {
                        return {
                            kind: 'group',
                            id: rec.id,
                            channel: rec.channel,
                            label: `钉钉群 ${rec.id.slice(0, 12)}`,
                            status: 'failed',
                            errorCode: 'group_not_allowed',
                            errorMessage: '该群聊未接入或未开放 Yulor 机器人发送权限',
                            textSent: false,
                            filesSentCount: 0,
                            filesFailedCount: channelUploads.length,
                        };
                    }

                    const embeddedSet = new Set(formatted.embeddedMediaIds);
                    const deliveredChunks: string[] = [];
                    for (const chunk of formatted.chunks) {
                        const res = await sendProactiveGroupMessage(
                            { fetch: guardedFetch(req, actor, rec.channel, runtime, rec.id), getAppToken: runtime.getAppToken },
                            {
                                robotCode: runtime.robotCode,
                                openConversationId: allowedGroup.conversationId,
                                msgKey: 'sampleMarkdown',
                                msgParam: { title: formatted.title, text: chunk },
                                wrapLinks: false,
                            },
                        );
                        if (!res.ok) {
                            const fail = describeDeliveryFailure(res);
                            const deliveredEmbeddedCount = channelUploads.filter(
                                (f) => f.msgKind === 'image' && embeddedSet.has(f.mediaId) && deliveredChunks.some((c) => c.includes(`(${f.mediaId})`)),
                            ).length;
                            return {
                                kind: 'group',
                                id: rec.id,
                                channel: rec.channel,
                                label: allowedGroup.label.slice(0, 128),
                                status: 'failed',
                                errorCode: fail.code,
                                errorMessage: deliveredChunks.length > 0 ? `部分正文已发送，后续分段失败（${fail.message}）` : fail.message,
                                textSent: deliveredChunks.length > 0,
                                filesSentCount: deliveredEmbeddedCount,
                                filesFailedCount: channelUploads.length - deliveredEmbeddedCount,
                            };
                        }
                        deliveredChunks.push(chunk);
                    }

                    let filesSentCount = 0;
                    let filesFailedCount = 0;
                    let lastFileError: { code: string; message: string } | null = null;
                    for (const file of channelUploads) {
                        if (file.msgKind === 'image' && embeddedSet.has(file.mediaId)) {
                            filesSentCount += 1;
                            continue;
                        }
                        const res = await sendProactiveGroupMessage(
                            { fetch: guardedFetch(req, actor, rec.channel, runtime, rec.id), getAppToken: runtime.getAppToken },
                            file.msgKind === 'image'
                                ? {
                                    robotCode: runtime.robotCode,
                                    openConversationId: allowedGroup.conversationId,
                                    msgKey: 'sampleImageMsg',
                                    msgParam: { photoURL: file.mediaId },
                                }
                                : {
                                    robotCode: runtime.robotCode,
                                    openConversationId: allowedGroup.conversationId,
                                    msgKey: 'sampleFile',
                                    msgParam: { mediaId: file.mediaId, fileName: file.fileName, fileType: file.fileType },
                                },
                        );
                        if (res.ok) {
                            filesSentCount += 1;
                        } else {
                            filesFailedCount += 1;
                            lastFileError = describeDeliveryFailure(res);
                        }
                    }

                    if (filesFailedCount > 0) {
                        return {
                            kind: 'group',
                            id: rec.id,
                            channel: rec.channel,
                            label: allowedGroup.label.slice(0, 128),
                            status: 'failed',
                            errorCode: lastFileError?.code || 'partial_file_failure',
                            errorMessage: `文字已送达，但有 ${filesFailedCount} 个文件发送失败`,
                            textSent: true,
                            filesSentCount,
                            filesFailedCount,
                        };
                    }
                    return {
                        kind: 'group',
                        id: rec.id,
                        channel: rec.channel,
                        label: allowedGroup.label.slice(0, 128),
                        status: 'sent',
                        textSent: true,
                        filesSentCount,
                        filesFailedCount: 0,
                    };
                };

                const recipientResults = await runWithConcurrency(dedupedRecipients, DELIVERY_CONCURRENCY, deliverToRecipient);
                const sentAt = now();
                const canonicalUploads = companyUploads.length > 0 ? companyUploads : personalUploads;
                const receipt: DingtalkForwardReceipt = {
                    id: `dtf_${randomUUID().replace(/-/g, '')}`,
                    accountId: actor.id,
                    sessionId: body.sessionId,
                    messageId: body.messageId,
                    contentMode,
                    note: body.note?.trim() ? body.note.trim().slice(0, 500) : null,
                    title: primaryFormatted.title,
                    fileNames: canonicalUploads.map((f) => f.originalName || f.fileName).slice(0, 10),
                    ...(primaryFormatted.truncated ? { truncated: true } : {}),
                    sentAt,
                    recipients: recipientResults,
                };

                // Post-delivery persistence & audit are strictly best-effort so a disk/DB glitch
                // never returns 500 after DingTalk messages were already delivered.
                try {
                    store.appendReceipt(receipt);
                } catch (err) {
                    log(`[dingtalk-forward] failed to persist receipt ${receipt.id}: ${err instanceof Error ? err.message : 'unknown'}`);
                }
                const recentUpdates: DingtalkForwardRecentTarget[] = recipientResults
                    .filter((r) => r.status === 'sent')
                    .map((r) => ({
                        kind: r.kind,
                        id: r.id,
                        channel: r.channel,
                        label: r.label,
                        lastSentAt: sentAt,
                    }));
                if (recentUpdates.length > 0) {
                    try {
                        store.recordRecent(actor.id, recentUpdates);
                    } catch (err) {
                        log(`[dingtalk-forward] failed to update recent targets: ${err instanceof Error ? err.message : 'unknown'}`);
                    }
                }

                const sentCount = recipientResults.filter((r) => r.status === 'sent').length;
                const failedCount = recipientResults.length - sentCount;
                try {
                    await deps.audit({
                        actorId: actor.id,
                        targetId: body.sessionId,
                        action: 'dingtalk.forward.send',
                        after: {
                            messageId: body.messageId,
                            contentMode,
                            recipientCount: recipientResults.length,
                            sentCount,
                            failedCount,
                            fileCount: canonicalUploads.length,
                        },
                    });
                } catch (err) {
                    log(`[dingtalk-forward] failed to write audit record: ${err instanceof Error ? err.message : 'unknown'}`);
                }

                return receipt;
            };

            const promise = executeForwardRequest();
            if (idempKey) {
                idempotencyCache.set(idempKey, { payloadHash, promise, expiresAt: now() + IDEMPOTENCY_TTL_MS });
                promise.catch(() => {
                    const entry = idempotencyCache.get(idempKey);
                    if (entry?.promise === promise) idempotencyCache.delete(idempKey);
                });
            }

            return { receipt: await promise };
        });
    });
}
