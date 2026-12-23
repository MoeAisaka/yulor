import { createInFlightAdmission } from '@/app/api/bodyLimits';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { AccessError, type AccountRole } from '../access/policy';
import { isPendingApprovalBlocked, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE } from '../access/pendingApproval';
import { parseRuntimeScope } from '../access/runtimeScope';
import { honorStore } from '../honors/store';
import { invalidateLeaderboardBoardCache } from '../leaderboard/routes';
import {
    feedbackStore,
    MAX_FEEDBACK_ATTACHMENT_BYTES,
    MAX_FEEDBACK_ATTACHMENTS_PER_ITEM,
    MAX_FEEDBACK_COMMENTS_PER_ITEM,
    MAX_FEEDBACK_TOTAL_ATTACHMENT_BYTES,
    SAFE_ATTACHMENT_NAME_RE,
} from './store';
import {
    FEEDBACK_ATTACHMENT_MIMES,
    FEEDBACK_CATEGORIES,
    FEEDBACK_SORTS,
    FEEDBACK_STATUSES,
    type FeedbackAttachmentMime,
    type FeedbackAttachmentRecord,
    type FeedbackCounts,
    type FeedbackItemRecord,
    type FeedbackItemView,
} from './types';

export interface FeedbackMemberInfo {
    id: string;
    displayName: string;
    department?: { topDeptName: string } | null;
}

export interface FeedbackRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    loadAccountRole: (id: string) => Promise<{ id: string; role: AccountRole; enabled: boolean } | null>;
    listMembers: () => Promise<FeedbackMemberInfo[]>;
    onCreated?: (item: FeedbackItemView) => Promise<void> | void;
    onTriaged?: (input: { actorAccountId: string; item: FeedbackItemView; statusChanged: boolean }) => Promise<void> | void;
    onOfficialComment?: (input: { actorAccountId: string; item: FeedbackItemView; commentBody: string }) => Promise<void> | void;
    onMutated?: () => Promise<void> | void;
    now?: () => number;
}

const CREATE_WINDOW_MS = 60 * 60 * 1000;
const CREATE_MAX_PER_WINDOW = 20;
const EDIT_MAX_PER_WINDOW = 60;
const COMMENT_MAX_PER_WINDOW = 60;
const RATE_LIMIT_MAP_MAX = 2_000;
const SMALL_JSON_BODY_LIMIT = 64 * 1024;
const FEEDBACK_CREATE_BODY_LIMIT = 90 * 1024 * 1024; // up to 6 x 10 MiB base64 screenshots + JSON
const MAX_BASE64_INPUT_LEN = 14_000_000; // > 10 MiB raw base64 (~13.98M chars)

const createRateWindows = new Map<string, number[]>();
const editRateWindows = new Map<string, number[]>();
const commentRateWindows = new Map<string, number[]>();

export function resetFeedbackRateLimitsForTests(): void {
    createRateWindows.clear();
    editRateWindows.clear();
    commentRateWindows.clear();
}

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : '';
}

function canManageFeedback(role: AccountRole): boolean {
    return role === 'admin' || role === 'co_admin';
}

function assertRateLimit(
    buckets: Map<string, number[]>,
    accountId: string,
    nowMs: number,
    maxPerWindow: number,
    message: string,
): void {
    const recent = (buckets.get(accountId) ?? []).filter((ts) => nowMs - ts < CREATE_WINDOW_MS);
    if (recent.length >= maxPerWindow) {
        buckets.set(accountId, recent);
        throw new AccessError(429, 'rate_limited', message);
    }
    recent.push(nowMs);
    if (buckets.size >= RATE_LIMIT_MAP_MAX && !buckets.has(accountId)) {
        for (const [key, timestamps] of buckets.entries()) {
            const alive = timestamps.filter((ts) => nowMs - ts < CREATE_WINDOW_MS);
            if (alive.length === 0) buckets.delete(key);
        }
        if (buckets.size >= RATE_LIMIT_MAP_MAX) {
            const firstKey = buckets.keys().next().value;
            if (firstKey) buckets.delete(firstKey);
        }
    }
    buckets.set(accountId, recent);
}

const listQuerySchema = z.object({
    status: z.union([z.enum(FEEDBACK_STATUSES), z.literal('')]).optional(),
    category: z.union([z.enum(FEEDBACK_CATEGORIES), z.literal('')]).optional(),
    mine: z.string().max(16).optional(),
    q: z.string().max(120).optional(),
    sort: z.enum(FEEDBACK_SORTS).optional().default('newest'),
    limit: z.coerce.number().int().min(1).max(200).optional().default(100),
}).strict();

const envSnapshotSchema = z.object({
    appVersion: z.string().trim().max(64).optional(),
    platform: z.string().trim().max(64).optional(),
    theme: z.enum(['light', 'dark']).optional(),
    viewport: z.string().trim().max(64).optional(),
    language: z.string().trim().max(32).optional(),
}).strict().nullable().optional();

const createFeedbackSchema = z.object({
    category: z.enum(FEEDBACK_CATEGORIES),
    title: z.string().trim().min(2).max(120),
    description: z.string().trim().max(4_000).optional().default(''),
    env: envSnapshotSchema,
    attachments: z.array(z.object({
        mimeType: z.enum(FEEDBACK_ATTACHMENT_MIMES),
        base64: z.string().min(8).max(MAX_BASE64_INPUT_LEN),
    }).strict()).max(MAX_FEEDBACK_ATTACHMENTS_PER_ITEM).optional().default([]),
}).strict();

const updateFeedbackSchema = z.object({
    category: z.enum(FEEDBACK_CATEGORIES).optional(),
    title: z.string().trim().min(2).max(120).optional(),
    description: z.string().trim().max(4_000).optional(),
    keepAttachmentIds: z.array(z.string().min(1).max(128)).max(MAX_FEEDBACK_ATTACHMENTS_PER_ITEM).optional(),
    attachments: z.array(z.object({
        mimeType: z.enum(FEEDBACK_ATTACHMENT_MIMES),
        base64: z.string().min(8).max(MAX_BASE64_INPUT_LEN),
    }).strict()).max(MAX_FEEDBACK_ATTACHMENTS_PER_ITEM).optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field must be provided',
});

const createCommentSchema = z.object({
    body: z.string().trim().min(1).max(2_000),
}).strict();

const triageSchema = z.object({
    status: z.enum(FEEDBACK_STATUSES).optional(),
    fixedInVersion: z.union([
        z.string().trim().regex(/^[\w.-]{1,32}$/),
        z.literal(''),
        z.null(),
    ]).optional(),
    adminNote: z.string().trim().max(1_000).nullable().optional(),
}).strict().refine((value) => Object.keys(value).length > 0, {
    message: 'At least one field must be provided',
});

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);

export function matchesImageMagicBytes(buf: Buffer, mimeType: FeedbackAttachmentMime): boolean {
    if (mimeType === 'image/png') {
        return buf.length >= 8 && buf.subarray(0, 8).equals(PNG_MAGIC);
    }
    if (mimeType === 'image/jpeg') {
        return buf.length >= 3 && buf.subarray(0, 3).equals(JPEG_MAGIC);
    }
    return buf.length >= 12
        && buf.toString('ascii', 0, 4) === 'RIFF'
        && buf.toString('ascii', 8, 12) === 'WEBP';
}

function extForMime(mimeType: FeedbackAttachmentMime): 'png' | 'jpg' | 'webp' {
    if (mimeType === 'image/png') return 'png';
    if (mimeType === 'image/jpeg') return 'jpg';
    return 'webp';
}

function decodeAndValidateAttachments(
    inputs: ReadonlyArray<{ mimeType: FeedbackAttachmentMime; base64: string }>,
): Array<{ mimeType: FeedbackAttachmentMime; ext: 'png' | 'jpg' | 'webp'; buffer: Buffer }> {
    const decoded: Array<{ mimeType: FeedbackAttachmentMime; ext: 'png' | 'jpg' | 'webp'; buffer: Buffer }> = [];
    for (const item of inputs) {
        const cleaned = item.base64.replace(/^data:image\/[a-zA-Z0-9.+-]+;base64,/i, '').replace(/\s+/g, '');
        if (!cleaned || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
            throw new AccessError(400, 'invalid_attachment', '截图编码格式无效');
        }
        const buffer = Buffer.from(cleaned, 'base64');
        if (buffer.length === 0 || buffer.length > MAX_FEEDBACK_ATTACHMENT_BYTES) {
            throw new AccessError(400, 'attachment_too_large', '单张截图大小不能超过 10 MB');
        }
        if (!matchesImageMagicBytes(buffer, item.mimeType)) {
            throw new AccessError(400, 'invalid_attachment', '仅支持真实的 PNG、JPEG 或 WEBP 图片');
        }
        decoded.push({ mimeType: item.mimeType, ext: extForMime(item.mimeType), buffer });
    }
    return decoded;
}

function isFeedbackUnclaimed(item: FeedbackItemRecord): boolean {
    return item.status === 'open'
        && item.statusUpdatedAt === null
        && item.statusUpdatedBy === null
        && !item.adminNote
        && !item.fixedInVersion
        && !item.comments.some((comment) => comment.isOfficial || comment.authorAccountId !== item.authorAccountId);
}

function canEditItem(item: FeedbackItemRecord, actor: { id: string; role: AccountRole }): boolean {
    return item.authorAccountId === actor.id && isFeedbackUnclaimed(item);
}

function canDeleteItem(item: FeedbackItemRecord, actor: { id: string; role: AccountRole }): boolean {
    if (canManageFeedback(actor.role)) return true;
    return item.authorAccountId === actor.id && isFeedbackUnclaimed(item);
}

function toItemView(
    item: FeedbackItemRecord,
    actor: { id: string; role: AccountRole },
    memberMap: ReadonlyMap<string, FeedbackMemberInfo>,
): FeedbackItemView {
    const author = memberMap.get(item.authorAccountId);
    const authorName = author?.displayName || item.authorName || item.authorAccountId.slice(0, 8);
    const authorDepartment = author?.department?.topDeptName ?? item.authorDepartment ?? null;
    const statusUpdater = item.statusUpdatedBy ? memberMap.get(item.statusUpdatedBy) : null;

    return {
        id: item.id,
        authorAccountId: item.authorAccountId,
        authorName,
        authorDepartment,
        category: item.category,
        status: item.status,
        title: item.title,
        description: item.description,
        env: item.env,
        attachments: item.attachments.map((att) => ({
            ...att,
            url: `/v1/lmc/feedback/attachments/${att.fileName}`,
        })),
        voteCount: item.voterIds.length,
        votedByMe: item.voterIds.includes(actor.id),
        commentCount: item.comments.length,
        comments: item.comments.map((comment) => ({
            ...comment,
            authorName: memberMap.get(comment.authorAccountId)?.displayName || comment.authorName,
        })),
        fixedInVersion: item.fixedInVersion,
        adminNote: item.adminNote,
        canEdit: canEditItem(item, actor),
        canDelete: canDeleteItem(item, actor),
        createdAt: item.createdAt,
        updatedAt: item.updatedAt,
        statusUpdatedAt: item.statusUpdatedAt,
        statusUpdatedByName: statusUpdater?.displayName ?? null,
    };
}

export function registerFeedbackRoutes(app: FastifyInstance, deps: FeedbackRouteDeps): void {
    const now = deps.now ?? (() => Date.now());

    app.register(async (scope) => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'invalid_origin' });
            }
        });

        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code, ...(error.details ?? {}) });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '输入参数格式无效', code: 'invalid_input' });
            }
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '请求内容无效或超出大小限制', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '反馈服务暂时不可用，请稍后重试', code: 'feedback_error' });
        });

        const requireAuth = async (req: FastifyRequest, allowedKinds: readonly string[]) => {
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified) throw new AccessError(401, 'auth_required', '请先登录 Yulor');
            if (!allowedKinds.includes(verified.kind)) {
                throw new AccessError(403, 'web_required', '此操作仅允许通过 Yulor 客户端或设备凭据执行');
            }
            const account = await deps.loadAccountRole(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            if (account.role !== 'admin' && await isPendingApprovalBlocked(account.id, async () => account.role)) {
                throw new AccessError(403, PENDING_APPROVAL_CODE, PENDING_APPROVAL_MESSAGE);
            }
            return { ...account, tokenKind: verified.kind, tokenExtras: verified.extras };
        };

        const loadMemberMap = async (): Promise<Map<string, FeedbackMemberInfo>> => {
            const members = await deps.listMembers();
            return new Map(members.map((member) => [member.id, member]));
        };

        scope.get('/v1/lmc/feedback/summary', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可查看产品反馈板');
            }
            if (!honorStore.getCommunityConfig().feedbackBoardEnabled) {
                return { openCount: 0, total: 0, canManage: false };
            }
            const canManage = canManageFeedback(actor.role);
            if (!canManage) {
                return { openCount: 0, total: 0, canManage: false };
            }
            const allItems = feedbackStore.list();
            let openCount = 0;
            for (const item of allItems) {
                if (item.status === 'open') openCount += 1;
            }
            return { openCount, total: allItems.length, canManage: true };
        });

        scope.get('/v1/lmc/feedback', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (!honorStore.getCommunityConfig().feedbackBoardEnabled) {
                throw new AccessError(403, 'feature_disabled', '管理员已关闭产品反馈板');
            }
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可查看产品反馈板');
            }
            const query = listQuerySchema.parse(req.query ?? {});
            const allItems = feedbackStore.list();
            const memberMap = await loadMemberMap();

            const counts: FeedbackCounts = {
                open: 0,
                confirmed: 0,
                planned: 0,
                resolved: 0,
                wont_fix: 0,
                total: allItems.length,
                mine: 0,
            };
            for (const item of allItems) {
                counts[item.status] += 1;
                if (item.authorAccountId === actor.id) counts.mine += 1;
            }

            const mineOnly = query.mine === '1' || query.mine === 'true';
            const search = (query.q ?? '').trim().toLowerCase();

            const filtered = allItems.filter((item) => {
                if (query.status && item.status !== query.status) return false;
                if (query.category && item.category !== query.category) return false;
                if (mineOnly && item.authorAccountId !== actor.id) return false;
                if (search) {
                    const resolvedAuthor = memberMap.get(item.authorAccountId)?.displayName || item.authorName;
                    const haystacks = [item.id, item.title, item.description, item.adminNote ?? '', resolvedAuthor];
                    if (!haystacks.some((text) => text.toLowerCase().includes(search))) return false;
                }
                return true;
            });

            filtered.sort((a, b) => {
                if (query.sort === 'votes') {
                    return (b.voterIds.length - a.voterIds.length) || (b.createdAt - a.createdAt);
                }
                if (query.sort === 'updated') {
                    return (b.updatedAt - a.updatedAt) || (b.createdAt - a.createdAt);
                }
                return b.createdAt - a.createdAt;
            });

            return {
                items: filtered.slice(0, query.limit).map((item) => toItemView(item, actor, memberMap)),
                counts,
                viewer: {
                    accountId: actor.id,
                    canManage: canManageFeedback(actor.role),
                },
            };
        });

        const feedbackCreateAdmission = createInFlightAdmission(4);
        const feedbackCreateAdmissions = new WeakMap<
            object,
            { actor: Awaited<ReturnType<typeof requireAuth>>; release: () => void }
        >();

        scope.post('/v1/lmc/feedback', {
            bodyLimit: FEEDBACK_CREATE_BODY_LIMIT,
            onRequest: async (req, reply) => {
                // Authenticate and cap concurrency BEFORE Fastify reads or JSON-parses up to 90 MiB.
                const actor = await requireAuth(req, ['web', 'device', 'session']);
                if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                    throw new AccessError(403, 'forbidden', '群聊机器人会话不可提交产品反馈');
                }
                const slot = feedbackCreateAdmission.acquire(req, reply);
                if (!slot.ok) {
                    throw slot.reason === 'closed'
                        ? new AccessError(400, 'client_closed', '连接已断开')
                        : new AccessError(503, 'feedback_busy', '当前反馈提交繁忙，请稍后重试');
                }
                feedbackCreateAdmissions.set(req, { actor, release: slot.release });
            },
        }, async (req, reply) => {
            const admitted = feedbackCreateAdmissions.get(req);
            try {
                const actor = admitted?.actor ?? await requireAuth(req, ['web', 'device', 'session']);
                if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                    throw new AccessError(403, 'forbidden', '群聊机器人会话不可提交产品反馈');
                }
                const body = createFeedbackSchema.parse(req.body ?? {});
                const decodedAttachments = decodeAndValidateAttachments(body.attachments);
                const nowMs = now();
                const memberMap = await loadMemberMap();
                const author = memberMap.get(actor.id);
                assertRateLimit(createRateWindows, actor.id, nowMs, CREATE_MAX_PER_WINDOW, '反馈提交过于频繁，请稍后再试');

                const incomingAttachmentBytes = decodedAttachments.reduce((sum, att) => sum + att.buffer.length, 0);
                if (
                    incomingAttachmentBytes > 0
                    && feedbackStore.totalAttachmentBytes() + incomingAttachmentBytes > MAX_FEEDBACK_TOTAL_ATTACHMENT_BYTES
                ) {
                    throw new AccessError(413, 'attachment_storage_full', '反馈截图总存储已达上限，请联系管理员清理历史反馈后再试');
                }

                const storedAttachments: FeedbackAttachmentRecord[] = [];
                const writtenPaths: string[] = [];
                try {
                    if (decodedAttachments.length > 0) {
                        const dir = feedbackStore.ensureAttachmentDir();
                        for (const att of decodedAttachments) {
                            const fileName = `${randomBytes(16).toString('hex')}.${att.ext}`;
                            const targetPath = join(dir, fileName);
                            writeFileSync(targetPath, att.buffer, { mode: 0o600, flag: 'wx' });
                            writtenPaths.push(targetPath);
                            storedAttachments.push({
                                id: randomUUID(),
                                fileName,
                                mimeType: att.mimeType,
                                size: att.buffer.length,
                                createdAt: nowMs,
                            });
                        }
                    }

                    const cleanEnv = body.env && Object.keys(body.env).length > 0 ? body.env : null;
                    const item: FeedbackItemRecord = {
                        id: `fb_${randomBytes(6).toString('hex')}`,
                        authorAccountId: actor.id,
                        authorName: author?.displayName || actor.id.slice(0, 8),
                        authorDepartment: author?.department?.topDeptName ?? null,
                        category: body.category,
                        status: 'open',
                        title: body.title,
                        description: body.description,
                        env: cleanEnv,
                        attachments: storedAttachments,
                        voterIds: [actor.id],
                        comments: [],
                        fixedInVersion: null,
                        adminNote: null,
                        createdAt: nowMs,
                        updatedAt: nowMs,
                        statusUpdatedAt: null,
                        statusUpdatedBy: null,
                    };
                    feedbackStore.add(item);
                    const view = toItemView(item, actor, memberMap);
                    void Promise.resolve().then(() => deps.onCreated?.(view)).catch(() => undefined);
                    return reply.code(201).send({ item: view });
                } catch (err) {
                    for (const filePath of writtenPaths) {
                        try { unlinkSync(filePath); } catch { /* best-effort */ }
                    }
                    throw err;
                }
            } finally {
                admitted?.release();
            }
        });

        scope.post<{ Params: { id: string } }>('/v1/lmc/feedback/:id/vote', { bodyLimit: SMALL_JSON_BODY_LIMIT }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可顶帖反馈');
            }
            const items = feedbackStore.list();
            const item = items.find((entry) => entry.id === req.params.id);
            if (!item) throw new AccessError(404, 'not_found', '该反馈不存在');
            const alreadyVoted = item.voterIds.includes(actor.id);
            item.voterIds = alreadyVoted
                ? item.voterIds.filter((id) => id !== actor.id)
                : [...item.voterIds, actor.id];
            feedbackStore.save(items);
            if (item.status === 'confirmed' || item.status === 'planned' || item.status === 'resolved') {
                invalidateLeaderboardBoardCache();
            }
            return {
                id: item.id,
                votedByMe: !alreadyVoted,
                voteCount: item.voterIds.length,
            };
        });

        scope.post<{ Params: { id: string } }>('/v1/lmc/feedback/:id/comments', { bodyLimit: SMALL_JSON_BODY_LIMIT }, async (req, reply) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可评论产品反馈');
            }
            const body = createCommentSchema.parse(req.body ?? {});
            // Load member metadata BEFORE reading the store so read-modify-write stays strictly synchronous.
            const memberMap = await loadMemberMap();
            const nowMs = now();
            assertRateLimit(commentRateWindows, actor.id, nowMs, COMMENT_MAX_PER_WINDOW, '评论过于频繁，请稍后再试');
            const items = feedbackStore.list();
            const item = items.find((entry) => entry.id === req.params.id);
            if (!item) throw new AccessError(404, 'not_found', '该反馈不存在');
            if (item.comments.length >= MAX_FEEDBACK_COMMENTS_PER_ITEM) {
                throw new AccessError(400, 'comment_limit', '该反馈评论数量已达上限');
            }
            const author = memberMap.get(actor.id);
            const comment = {
                id: `fbc_${randomBytes(6).toString('hex')}`,
                authorAccountId: actor.id,
                authorName: author?.displayName || actor.id.slice(0, 8),
                body: body.body,
                isOfficial: canManageFeedback(actor.role),
                createdAt: nowMs,
            };
            item.comments.push(comment);
            item.updatedAt = nowMs;
            feedbackStore.save(items);
            const view = toItemView(item, actor, memberMap);
            if (comment.isOfficial) {
                void Promise.resolve().then(() => deps.onOfficialComment?.({
                    actorAccountId: actor.id,
                    item: view,
                    commentBody: comment.body,
                })).catch(() => undefined);
            }
            return reply.code(201).send({
                comment,
                item: view,
            });
        });

        scope.patch<{ Params: { id: string } }>('/v1/lmc/feedback/:id/triage', { bodyLimit: SMALL_JSON_BODY_LIMIT }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可分诊产品反馈');
            }
            if (!canManageFeedback(actor.role)) {
                throw new AccessError(403, 'admin_required', '仅管理员或协管员可更新反馈状态');
            }
            const body = triageSchema.parse(req.body ?? {});
            const memberMap = await loadMemberMap();
            const items = feedbackStore.list();
            const item = items.find((entry) => entry.id === req.params.id);
            if (!item) throw new AccessError(404, 'not_found', '该反馈不存在');
            const nowMs = now();
            const statusChanged = body.status !== undefined && body.status !== item.status;
            const prevFixedInVersion = item.fixedInVersion;
            const prevAdminNote = item.adminNote;
            if (statusChanged) {
                item.status = body.status!;
                item.statusUpdatedAt = nowMs;
                item.statusUpdatedBy = actor.id;
            }
            if ('fixedInVersion' in body) {
                item.fixedInVersion = body.fixedInVersion ? body.fixedInVersion : null;
            }
            if ('adminNote' in body) {
                item.adminNote = body.adminNote ? body.adminNote : null;
            }
            const versionChanged = item.fixedInVersion !== prevFixedInVersion;
            const noteChanged = item.adminNote !== prevAdminNote;
            item.updatedAt = nowMs;
            feedbackStore.save(items);
            const view = toItemView(item, actor, memberMap);
            if (statusChanged) {
                invalidateLeaderboardBoardCache();
                void Promise.resolve().then(() => deps.onMutated?.()).catch(() => undefined);
            }
            if (statusChanged || noteChanged || versionChanged) {
                void Promise.resolve().then(() => deps.onTriaged?.({
                    actorAccountId: actor.id,
                    item: view,
                    statusChanged,
                })).catch(() => undefined);
            }
            return { item: view };
        });

        scope.patch<{ Params: { id: string } }>('/v1/lmc/feedback/:id', {
            bodyLimit: FEEDBACK_CREATE_BODY_LIMIT,
            onRequest: async (req, reply) => {
                const actor = await requireAuth(req, ['web', 'device']);
                const slot = feedbackCreateAdmission.acquire(req, reply);
                if (!slot.ok) {
                    throw slot.reason === 'closed'
                        ? new AccessError(400, 'client_closed', '连接已断开')
                        : new AccessError(503, 'feedback_busy', '当前反馈编辑繁忙，请稍后重试');
                }
                feedbackCreateAdmissions.set(req, { actor, release: slot.release });
            },
        }, async (req) => {
            const admitted = feedbackCreateAdmissions.get(req);
            try {
                const actor = admitted?.actor ?? await requireAuth(req, ['web', 'device']);
                const body = updateFeedbackSchema.parse(req.body ?? {});
                const decodedAttachments = body.attachments ? decodeAndValidateAttachments(body.attachments) : [];
                const memberMap = await loadMemberMap();
                const nowMs = now();
                assertRateLimit(editRateWindows, actor.id, nowMs, EDIT_MAX_PER_WINDOW, '反馈编辑过于频繁，请稍后再试');

                const items = feedbackStore.list();
                const item = items.find((entry) => entry.id === req.params.id);
                if (!item) throw new AccessError(404, 'not_found', '该反馈不存在');
                if (!canEditItem(item, actor)) {
                    throw new AccessError(403, 'forbidden', '仅可编辑本人尚未被认领处理且无他人回复的反馈');
                }

                let keptAttachments: FeedbackAttachmentRecord[] = item.attachments;
                let removedAttachments: FeedbackAttachmentRecord[] = [];
                if (body.keepAttachmentIds !== undefined) {
                    const byId = new Map(item.attachments.map((att) => [att.id, att]));
                    const keptIds = new Set<string>();
                    const orderedKept: FeedbackAttachmentRecord[] = [];
                    for (const rawId of body.keepAttachmentIds) {
                        if (keptIds.has(rawId)) continue;
                        const found = byId.get(rawId);
                        if (!found) {
                            throw new AccessError(400, 'invalid_attachment', '保留的截图标识无效');
                        }
                        keptIds.add(rawId);
                        orderedKept.push(found);
                    }
                    keptAttachments = orderedKept;
                    removedAttachments = item.attachments.filter((att) => !keptIds.has(att.id));
                }

                if (keptAttachments.length + decodedAttachments.length > MAX_FEEDBACK_ATTACHMENTS_PER_ITEM) {
                    throw new AccessError(400, 'too_many_attachments', `最多只能上传 ${MAX_FEEDBACK_ATTACHMENTS_PER_ITEM} 张截图`);
                }

                const incomingBytes = decodedAttachments.reduce((sum, att) => sum + att.buffer.length, 0);
                const removedBytes = removedAttachments.reduce((sum, att) => sum + att.size, 0);
                const netDelta = Math.max(0, incomingBytes - removedBytes);
                if (netDelta > 0 && feedbackStore.totalAttachmentBytes() + netDelta > MAX_FEEDBACK_TOTAL_ATTACHMENT_BYTES) {
                    throw new AccessError(413, 'attachment_storage_full', '反馈截图总存储已达上限，请联系管理员清理历史反馈后再试');
                }

                const addedAttachments: FeedbackAttachmentRecord[] = [];
                const writtenPaths: string[] = [];
                try {
                    if (decodedAttachments.length > 0) {
                        const dir = feedbackStore.ensureAttachmentDir();
                        for (const att of decodedAttachments) {
                            const fileName = `${randomBytes(16).toString('hex')}.${att.ext}`;
                            const targetPath = join(dir, fileName);
                            writeFileSync(targetPath, att.buffer, { mode: 0o600, flag: 'wx' });
                            writtenPaths.push(targetPath);
                            addedAttachments.push({
                                id: randomUUID(),
                                fileName,
                                mimeType: att.mimeType,
                                size: att.buffer.length,
                                createdAt: nowMs,
                            });
                        }
                    }

                    if (body.category !== undefined) item.category = body.category;
                    if (body.title !== undefined) item.title = body.title;
                    if (body.description !== undefined) item.description = body.description;
                    if (body.keepAttachmentIds !== undefined || decodedAttachments.length > 0) {
                        item.attachments = [...keptAttachments, ...addedAttachments];
                    }
                    item.updatedAt = nowMs;
                    feedbackStore.save(items);
                } catch (err) {
                    for (const filePath of writtenPaths) {
                        try { unlinkSync(filePath); } catch { /* best-effort */ }
                    }
                    throw err;
                }

                if (removedAttachments.length > 0) {
                    feedbackStore.removeAttachments(removedAttachments);
                }
                return { item: toItemView(item, actor, memberMap) };
            } finally {
                admitted?.release();
            }
        });

        scope.delete<{ Params: { id: string } }>('/v1/lmc/feedback/:id', { bodyLimit: SMALL_JSON_BODY_LIMIT }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            const items = feedbackStore.list();
            const item = items.find((entry) => entry.id === req.params.id);
            if (!item) throw new AccessError(404, 'not_found', '该反馈不存在');
            if (!canDeleteItem(item, actor)) {
                throw new AccessError(403, 'forbidden', '仅可删除本人尚未处理且无他人回复的反馈');
            }
            feedbackStore.save(items.filter((entry) => entry.id !== item.id));
            feedbackStore.removeAttachments(item.attachments);
            invalidateLeaderboardBoardCache();
            if (item.status === 'open') {
                void Promise.resolve().then(() => deps.onMutated?.()).catch(() => undefined);
            }
            return { ok: true, id: item.id };
        });

        scope.get<{ Params: { fileName: string } }>('/v1/lmc/feedback/attachments/:fileName', async (req, reply) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可访问反馈截图');
            }
            const fileName = req.params.fileName;
            if (!SAFE_ATTACHMENT_NAME_RE.test(fileName)) {
                throw new AccessError(404, 'not_found', '截图不存在');
            }
            const stored = feedbackStore.findAttachment(fileName);
            if (!stored) {
                throw new AccessError(404, 'not_found', '截图不存在');
            }
            const data = feedbackStore.readAttachmentFile(fileName);
            if (!data) {
                throw new AccessError(404, 'not_found', '截图不存在');
            }
            reply
                .header('Cache-Control', 'private, max-age=300')
                .header('X-Content-Type-Options', 'nosniff')
                .header('Content-Security-Policy', 'sandbox')
                .type(stored.mimeType);
            return data;
        });
    });
}
