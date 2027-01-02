import { activeProxy, proxySchema, requiresOwner, sensitiveWork, workSensitivity } from './workSafety';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError, type AccountRole } from '../access/policy';
import { assertPromptAllowed } from '../access/promptGuardrails';
import { parseRuntimeScope } from '../access/runtimeScope';
import { briefingStore } from '../briefings/store';
import { feedbackStore } from '../feedback/store';
import {
    LIAISON_MAX_HOPS,
    presentLiaisonRequestForViewer,
    scrubLiaisonText,
    teamLiaisonStore,
    type LiaisonRequestKind,
    type LiaisonRequestPublicView,
    type LiaisonRequestRecord,
    type OpenWorkDigestRecord,
} from './store';

/**
 * Team Colleague AI Liaison & Executive Global Intelligence routes (v2.10.158).
 *
 * Security boundaries:
 *   - Public DingTalk group-bot sessions (`botMode === 'group'`) are strictly forbidden on ALL routes.
 *   - Member preference updates (`PATCH /v1/lmc/liaison/prefs`) and owner coordination decisions
 *     (`POST /v1/lmc/liaison/requests/:id/decision`) require a Web bearer token (`tokenKind === 'web'`)
 *     so neither session tokens nor local CLI device tokens (access.key) can self-approve or weaken privacy.
 *   - Prompt guardrails (`assertPromptAllowed`) screen colleague questions and replies before storage
 *     so policy-blocked text never enters a target session's encrypted outbox.
 *   - Private/locked/isolated sessions never publish open digests; `DELETE /directory/:sessionId`
 *     immediately removes the digest AND scrubs any cached `fallbackDigest` snapshots.
 *   - `readonly_query` auto-routes to target's pinned open session ONLY when admin policy & target prefs
 *     allow `autoReadOnlyReply` AND THAT EXACT pinned session is live; otherwise falls back to the latest
 *     sanitized digest and parks as `awaiting_owner_approval`. `coordinate` ALWAYS parks for owner approval.
 *   - Hop depth is derived strictly server-side from active/recent inbound requests on `fromSessionId`.
 *   - Inbox delivery uses claim lease + explicit `POST /v1/lmc/liaison/inbox/ack`.
 *   - `GET /v1/lmc/executive/intelligence` requires `role === 'admin' || executiveBriefing === true`
 *     and aggregates all 5 team sources strictly read-only with secret/path scrubbing & audience isolation.
 */

export interface LiaisonMemberDirectoryItem {
    accountId: string;
    username: string | null;
    displayName: string;
    department: string | null;
    avatarUrl: string | null;
    role: AccountRole;
    teamLiaisonEnabled: boolean;
    hasActiveSession: boolean;
}

export interface LiaisonActorContext {
    id: string;
    role: AccountRole;
    enabled: boolean;
    approvalPending: boolean;
    displayName: string;
    department: string | null;
    teamLiaisonEnabled: boolean;
    executiveBriefing: boolean;
    tokenKind: 'web' | 'device' | 'session';
    scopedSessionId: string | null;
    groupBot: boolean;
}

export interface ExecutiveKnowledgeHit {
    id: string;
    kind: string;
    name: string;
    description: string;
    /** Optional full-text field used strictly for server-side search matching (never returned in JSON). */
    searchText?: string;
    authorName: string | null;
    usageCount: number;
    scope: string;
}

export interface ExecutiveRoutineRecapHit {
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
}

export interface ExecutiveSharedSessionHit {
    sessionId: string;
    ownerAccountId: string;
    ownerName: string;
    department: string | null;
    active: boolean;
    updatedAt: number;
}

export interface ExecutiveSpecialistHit {
    id: string;
    name: string;
    role: string;
    duty: string;
    icon: string;
    status: 'active' | 'scheduled' | 'needs_approval' | 'standby';
    runs7d: number;
    completed7d: number;
    pendingApprovals: number;
    lastRunAt: number | null;
    lastSummary: string | null;
    latestDeliverable: { label: string; url: string; kind: string } | null;
}

export interface ExecutiveResourceHit {
    id: string;
    name: string;
    project: string;
    type: string;
    description: string;
    conclusion: string | null;
    ownerName: string;
    hosted: boolean;
    url: string;
    submittedToExecutive: boolean;
    pinnedGlobally: boolean;
    updatedAt: number;
}

export interface ExecutiveMemberSessionHit {
    identityKind?: 'human' | 'specialist';
    specialistId?: string | null;
    badgeNumber?: number | null;
    specialistAvatarUrl?: string | null;
    ownerAccountId?: string | null;
    ownerDisplayName?: string | null;
    canApproveTools?: boolean;
    sessionId: string;
    accountId: string;
    ownerName: string;
    ownerRole: AccountRole;
    department: string | null;
    title: string;
    summary: string | null;
    project: string | null;
    engine: string;
    active: boolean;
    seq: number;
    updatedAt: number;
}

export interface ExecutiveMemberSessionTurn {
    seq: number;
    role: 'user' | 'assistant' | 'note';
    createdAt: number | null;
    text: string;
    tools?: string[];
}

export interface ExecutiveMemberSessionTranscriptResult {
    session: ExecutiveMemberSessionHit;
    turns: ExecutiveMemberSessionTurn[];
    hasMore: boolean;
    oldestSeq: number | null;
}

export interface LiaisonAndExecutiveRouteDeps {
    readOfflineWork?: (owner: string, pinned: string | undefined, publishedIds: string[]) => Promise<Array<{ sessionId: string }>>;
    hasOnlineSession?: (owner: string) => Promise<boolean>;
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    multiAccountEnabled: () => boolean;
    loadActor: (accountId: string) => Promise<{
        id: string;
        role: AccountRole;
        enabled: boolean;
        approvalPending: boolean;
        displayName: string;
        department: string | null;
        teamLiaisonEnabled: boolean;
        executiveBriefing: boolean;
    } | null>;
    listMembers: () => Promise<LiaisonMemberDirectoryItem[]>;
    ownsSession: (accountId: string, sessionId: string) => Promise<boolean>;
    /** Verifies whether THAT SPECIFIC sessionId belonging to accountId is currently live/active. */
    isSessionLive: (accountId: string, sessionId: string) => Promise<boolean>;
    /** Returns the set of currently live/active sessionIds (for specified accountIds or all accounts when omitted). */
    listLiveSessionIds: (accountIds?: string[]) => Promise<Set<string>>;
    listTeamKnowledge?: (viewer: { accountId: string; role: AccountRole }) => Promise<ExecutiveKnowledgeHit[]>;
    listTeamRoutineRecaps?: (viewer: { accountId: string; role: AccountRole }) => Promise<ExecutiveRoutineRecapHit[]>;
    listSharedSessionsForActor?: (accountId: string, authKind: 'web' | 'device' | 'session') => Promise<ExecutiveSharedSessionHit[]>;
    listSpecialistsIntel?: (viewer: { accountId: string; role: AccountRole }) => Promise<ExecutiveSpecialistHit[]>;
    listExecutiveResources?: (viewer: { accountId: string; role: AccountRole; isExecutive: boolean }) => Promise<ExecutiveResourceHit[]>;
    /** Read-only cross-member session search for executives/admins (excludes admin sessions for non-admins and confidential sessions for all). */
    listExecutiveMemberSessions?: (input: {
        identityFilter?: 'all' | 'human' | 'specialist';
        viewerAccountId: string;
        viewerRole: AccountRole;
        query?: string;
        department?: string;
        member?: string;
        limit: number;
    }) => Promise<ExecutiveMemberSessionHit[]>;
    /** Read-only cross-member session transcript drill-down for executives/admins (excludes admin sessions for non-admins and confidential sessions for all). */
    readExecutiveMemberSessionTranscript?: (input: {
        viewerAccountId: string;
        viewerRole: AccountRole;
        sessionId: string;
        limit: number;
        beforeSeq?: number;
    }) => Promise<ExecutiveMemberSessionTranscriptResult | null>;
    onApprovalRequired?: (rec: LiaisonRequestRecord) => Promise<void>;
    onAutoAnswered?: (rec: LiaisonRequestRecord) => Promise<void>;
    onReplyReceived?: (rec: LiaisonRequestRecord) => Promise<void>;
    notifyRealtime?: (accountIds: string[]) => void;
    audit?: (entry: { actorId: string; targetId: string; action: string; after?: Record<string, unknown> }) => Promise<void>;
    store?: typeof teamLiaisonStore;
    now?: () => number;
    log?: (message: string) => void;
}

const SAFE_ID = z.string().min(1).max(191).regex(/^[A-Za-z0-9._:@/-]+$/);

const prefsPatchSchema = z.object({
    outOfOfficeProxy: proxySchema.optional(),
    enabled: z.boolean().optional(),
    autoReadOnlyReply: z.boolean().optional(),
    shareWorkDigest: z.boolean().optional(),
}).strict().refine((v) => Object.keys(v).length > 0, '至少提供一个配置字段');

const directoryQuerySchema = z.object({
    q: z.string().max(120).optional(),
    department: z.string().max(64).optional(),
    includeSelf: z.enum(['0', '1', 'false', 'true']).optional(),
}).strict();

const upsertDigestSchema = z.object({
    sessionId: SAFE_ID,
    title: z.string().min(1).max(120),
    project: z.string().max(260).optional(),
    engine: z.string().max(32).optional(),
    status: z.enum(['working', 'idle', 'offline']).optional(),
    summary: z.string().max(600).optional(),
    tags: z.array(z.string().min(1).max(32)).max(8).optional(),
}).strict();

const createRequestSchema = z.object({
    clientRequestId: SAFE_ID.optional(),
    toAccountId: SAFE_ID,
    targetSessionId: SAFE_ID.optional(),
    fromSessionId: SAFE_ID.optional(),
    kind: z.enum(['readonly_query', 'coordinate', 'action_request']).default('readonly_query'),
    subject: z.string().min(1).max(120),
    question: z.string().min(1).max(2_000),
    contextSnippet: z.string().max(600).optional(),
}).strict();

const listRequestsQuerySchema = z.object({
    direction: z.enum(['incoming', 'outgoing', 'all']).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

const sessionInboxQuerySchema = z.object({
    sessionId: SAFE_ID,
}).strict();

const sessionInboxAckSchema = z.object({
    sessionId: SAFE_ID,
    inboundIds: z.array(SAFE_ID).max(20).optional(),
    outboundIds: z.array(SAFE_ID).max(20).optional(),
}).strict();

const sessionReplySchema = z.object({
    sessionId: SAFE_ID,
    action: z.enum(['reply', 'escalate_to_owner']).default('reply'),
    answer: z.string().max(4_000).optional(),
    reason: z.string().max(240).optional(),
}).strict();

const ownerDecisionSchema = z.object({
    decision: z.enum(['approve_ai', 'manual_reply', 'decline']),
    targetSessionId: SAFE_ID.optional(),
    message: z.string().max(4_000).optional(),
}).strict();

const executiveIntelQuerySchema = z.object({
    identityFilter: z.enum(['all', 'human', 'specialist']).optional(),
    q: z.string().max(160).optional(),
    department: z.string().max(64).optional(),
    member: z.string().max(64).optional(),
    sources: z.string().max(240).optional(),
    limit: z.coerce.number().int().min(1).max(100).optional(),
}).strict();

const executiveTranscriptQuerySchema = z.object({
    limit: z.coerce.number().int().min(1).max(200).optional(),
    before_seq: z.coerce.number().int().min(1).max(2_147_483_647).optional(),
}).strict();

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7).trim() : '';
}

function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
    const parsed = schema.safeParse(value);
    if (!parsed.success) {
        throw new AccessError(400, 'invalid_input', '输入参数无效');
    }
    return parsed.data;
}

function matchesSearch(query: string, fields: ReadonlyArray<string | null | undefined>): boolean {
    const q = query.trim().toLowerCase();
    if (!q) return true;
    const words = q.split(/\s+/).filter(Boolean);
    const haystack = fields.filter(Boolean).join(' ').toLowerCase();
    return words.every((w) => haystack.includes(w));
}

function matchesDepartment(filter: string | undefined, value: string | null | undefined): boolean {
    const f = filter?.trim().toLowerCase();
    if (!f) return true;
    return (value ?? '').toLowerCase().includes(f);
}

const ALL_EXEC_SOURCES = new Set([
    'knowledge',
    'briefings_routines',
    'community_feedback',
    'shared_sessions',
    'open_work_digests',
    'specialists',
    'resources',
    'member_sessions',
]);

export function registerLiaisonAndExecutiveRoutes(
    app: FastifyInstance<any, any, any, any>,
    deps: LiaisonAndExecutiveRouteDeps,
) {
    const store = deps.store ?? teamLiaisonStore;
    const now = deps.now ?? Date.now;
    const log = deps.log ?? (() => {});

    const buckets = new Map<string, { count: number; until: number }>();
    const allow = (key: string, max: number) => {
        const ts = now();
        if (buckets.size > 5_000) {
            for (const [k, v] of buckets) {
                if (v.until <= ts) buckets.delete(k);
            }
        }
        const cur = buckets.get(key);
        const bucket = cur && cur.until > ts ? cur : { count: 0, until: ts + 15 * 60_000 };
        if (bucket.count >= max) return false;
        bucket.count += 1;
        buckets.set(key, bucket);
        return true;
    };

    const flushStaleResults = (res: { escalated: LiaisonRequestRecord[]; expired: LiaisonRequestRecord[] }) => {
        for (const rec of res.escalated) {
            deps.notifyRealtime?.([rec.fromAccountId, rec.toAccountId]);
            void deps.onApprovalRequired?.(rec).catch((err) => {
                log(`[liaison] escalation notify failed: ${err instanceof Error ? err.message : 'unknown'}`);
            });
        }
        for (const rec of res.expired) {
            deps.notifyRealtime?.([rec.fromAccountId, rec.toAccountId]);
            void deps.onReplyReceived?.(rec).catch((err) => {
                log(`[liaison] expiry notify failed: ${err instanceof Error ? err.message : 'unknown'}`);
            });
        }
    };

    const sweepAndFlush = () => {
        const res = store.sweepStaleRequests(now());
        flushStaleResults(res);
    };

    const loadMemberDirectoryMap = async (): Promise<Map<string, LiaisonMemberDirectoryItem>> => {
        const members = await deps.listMembers().catch(() => []);
        return new Map(members.map((m) => [m.accountId, m]));
    };

    const hydrateRequestView = <T extends LiaisonRequestPublicView>(
        view: T,
        memberById: ReadonlyMap<string, LiaisonMemberDirectoryItem>,
    ): T & { fromAvatarUrl: string | null; toAvatarUrl: string | null } => {
        const fromMember = memberById.get(view.fromAccountId);
        const toMember = memberById.get(view.toAccountId);
        return {
            ...view,
            ...(fromMember?.displayName ? { fromDisplayName: fromMember.displayName } : {}),
            ...(fromMember?.department ? { fromDepartment: fromMember.department } : {}),
            ...(toMember?.displayName ? { toDisplayName: toMember.displayName } : {}),
            ...(toMember?.department ? { toDepartment: toMember.department } : {}),
            fromAvatarUrl: fromMember?.avatarUrl ?? null,
            toAvatarUrl: toMember?.avatarUrl ?? null,
        };
    };

    const buildAdminAllowedLookup = async (): Promise<(accountId: string) => boolean> => {
        const memberById = await loadMemberDirectoryMap();
        return (accountId: string) => memberById.get(accountId)?.teamLiaisonEnabled === true;
    };

    const screenLiaisonPrompt = (
        parts: Array<{ raw?: string | null; maxChars: number; allowNewlines?: boolean }>,
        opts: { engine?: string | null; actorRole: AccountRole },
    ) => {
        const rawCombined = parts.map((p) => p.raw ?? '').filter(Boolean).join('\n');
        const scrubbedCombined = parts
            .map((p) => (p.raw ? scrubLiaisonText(p.raw, p.maxChars, p.allowNewlines === true) : ''))
            .filter(Boolean)
            .join('\n');
        // Screen BOTH raw and exact post-scrubbed stored text so newline/control-char normalization can never bypass guardrails.
        if (rawCombined) {
            assertPromptAllowed({ text: rawCombined, level: 'strict', engine: opts.engine ?? null, actorRole: opts.actorRole });
        }
        if (scrubbedCombined && scrubbedCombined !== rawCombined) {
            assertPromptAllowed({ text: scrubbedCombined, level: 'strict', engine: opts.engine ?? null, actorRole: opts.actorRole });
        }
    };

    const viewRequest = async (
        rec: LiaisonRequestRecord,
        viewerAccountId: string,
        memberById?: ReadonlyMap<string, LiaisonMemberDirectoryItem>,
    ) => {
        const targetPrefs = store.getPrefs(rec.toAccountId);
        // Fail-closed when loadActor fails or returns null so a requester never sees fallbackDigest on lookup error.
        const [targetAdminAllowed, directoryMap] = await Promise.all([
            viewerAccountId === rec.toAccountId
                ? Promise.resolve(true)
                : deps.loadActor(rec.toAccountId)
                    .then((targetActor) => Boolean(targetActor && targetActor.enabled && targetActor.teamLiaisonEnabled))
                    .catch(() => false),
            memberById ? Promise.resolve(memberById) : loadMemberDirectoryMap(),
        ]);
        const digestSid = rec.fallbackDigestSessionId ?? rec.targetSessionId;
        const hasOpenDigest = Boolean(
            targetAdminAllowed
            && digestSid
            && store.findDigest(digestSid)
            && targetPrefs.enabled
            && targetPrefs.shareWorkDigest,
        );
        return hydrateRequestView(presentLiaisonRequestForViewer(rec, viewerAccountId, { hasOpenDigest }), directoryMap);
    };

    async function applyOwnerDecisionForActor(
        actor: { id: string; teamLiaisonEnabled: boolean },
        id: string,
        body: z.infer<typeof ownerDecisionSchema>,
    ) {
        sweepAndFlush();
        let resolvedApproveSessionId: string | null = null;
        if ((body.decision === 'manual_reply' || body.decision === 'decline') && body.message?.trim()) {
            const existing = store.getRequest(id);
            const requester = existing ? await deps.loadActor(existing.fromAccountId).catch(() => null) : null;
            screenLiaisonPrompt(
                [{ raw: body.message, maxChars: body.decision === 'decline' ? 400 : 4_000, allowNewlines: body.decision === 'manual_reply' }],
                { actorRole: requester?.role ?? 'member' },
            );
        }
        if (body.decision === 'approve_ai') {
            if (!actor.teamLiaisonEnabled) {
                throw new AccessError(403, 'liaison_disabled_by_admin', '管理员已关闭当前账号的团队 AI 互联权限');
            }
            const current = store.getRequest(id);
            if (!current || current.toAccountId !== actor.id) {
                throw new AccessError(404, 'not_found', '互联请求不存在或无权操作');
            }
            const candidateSessionId = body.targetSessionId?.trim() || current.targetSessionId || null;
            if (candidateSessionId) {
                if (!(await deps.ownsSession(actor.id, candidateSessionId))) {
                    throw new AccessError(404, 'not_found', '所选应答会话不存在或不属于当前账号');
                }
                const openDigest = store.findDigest(candidateSessionId);
                const live = await deps.isSessionLive(actor.id, candidateSessionId).catch(() => false);
                if (!openDigest || openDigest.accountId !== actor.id || !live) {
                    throw new AccessError(409, 'target_session_unavailable', '所选会话当前不在线或处于私密隔离状态，请先唤醒开放会话或改为亲自回复');
                }
                resolvedApproveSessionId = candidateSessionId;
            } else {
                const liveSet = await deps.listLiveSessionIds([actor.id]).catch(() => new Set<string>());
                const liveOpen = store.listDigests(now()).find((d) => d.accountId === actor.id && liveSet.has(d.sessionId));
                if (!liveOpen) {
                    throw new AccessError(409, 'target_session_unavailable', '当前暂无在线的开放工作会话可代答，请直接亲自回复或先唤醒一个开放会话');
                }
                resolvedApproveSessionId = liveOpen.sessionId;
            }
        }
        const updated = store.applyOwnerDecision({
            requestId: id,
            ownerAccountId: actor.id,
            decision: body.decision,
            targetSessionId: resolvedApproveSessionId,
            message: body.message ?? null,
        }, now());

        deps.notifyRealtime?.([updated.fromAccountId, updated.toAccountId]);
        if (updated.status === 'answered' || updated.status === 'declined') {
            void deps.onReplyReceived?.(updated).catch(() => {});
        }
        void deps.audit?.({
            actorId: actor.id,
            targetId: updated.fromAccountId,
            action: `liaison.decision.${body.decision}`,
            after: { id: updated.id, status: updated.status },
        }).catch(() => {});
        return updated;
    }

    app.register(async (scope) => {
        scope.addHook('onRequest', async (req, reply) => {
            reply.header('Cache-Control', 'no-store');
            if (req.headers.origin && req.headers.origin !== deps.origin) {
                return reply.code(403).send({ error: '请求来源无效', code: 'origin_invalid' });
            }
        });
        scope.setErrorHandler((error, _req, reply) => {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            const statusCode = (error as { statusCode?: number } | null)?.statusCode;
            if (statusCode && statusCode >= 400 && statusCode < 500) {
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '团队协同服务暂时不可用，请稍后重试', code: 'liaison_internal_error' });
        });

        const requireActor = async (
            req: FastifyRequest,
            opts?: { webOnly?: boolean; requireLiaison?: boolean; requireExecutive?: boolean },
        ): Promise<LiaisonActorContext> => {
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified) {
                throw new AccessError(401, 'unauthorized', '请先登录');
            }
            if (verified.kind !== 'web' && verified.kind !== 'device' && verified.kind !== 'session') {
                throw new AccessError(401, 'unauthorized', '凭证类型无效');
            }
            const rawKind = verified.kind;
            const runtimeScope = rawKind === 'session' ? parseRuntimeScope(verified.extras) : null;
            if (rawKind === 'session' && !runtimeScope) {
                throw new AccessError(401, 'unauthorized', '会话凭证无效');
            }
            if (runtimeScope?.botMode === 'group') {
                throw new AccessError(403, 'group_bot_forbidden', '公开群聊机器人不可访问团队成员互联或高管检索');
            }
            if (opts?.webOnly && rawKind !== 'web') {
                throw new AccessError(403, 'web_required', '该隐私或确认操作仅支持在网页端执行');
            }
            const loaded = await deps.loadActor(verified.userId);
            if (!loaded || !loaded.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            if (loaded.role !== 'admin' && loaded.approvalPending) {
                throw new AccessError(403, 'approval_pending', '账号正在等待管理员审核');
            }
            if (opts?.requireExecutive && loaded.role !== 'admin' && loaded.role !== 'executive' && !loaded.executiveBriefing) {
                throw new AccessError(403, 'executive_required', '仅管理员与高管可使用跨团队全局信息检索');
            }
            if (opts?.requireLiaison && !loaded.teamLiaisonEnabled) {
                throw new AccessError(403, 'liaison_disabled_by_admin', '管理员已关闭当前账号的团队 AI 互联权限');
            }
            return {
                ...loaded,
                tokenKind: rawKind,
                scopedSessionId: runtimeScope?.sessionId ?? null,
                groupBot: false,
            };
        };

        scope.get('/v1/lmc/liaison/policy', async req => {
            const actor = await requireActor(req);
            const prefs = store.getPrefs(actor.id);
            return { ...prefs, outOfOfficeProxy: prefs.outOfOfficeProxy ?? { enabled: false } };
        });
        scope.put('/v1/lmc/liaison/policy', { bodyLimit: 16384 }, async req => {
            const actor = await requireActor(req, { webOnly: true });
            const { prefs, escalated } = store.patchPrefs(actor.id, parseInput(prefsPatchSchema, req.body), now());
            flushStaleResults({ escalated, expired: [] });
            void deps.audit?.({ actorId: actor.id, targetId: actor.id, action: 'liaison.policy.update',
                after: { enabled: prefs.outOfOfficeProxy?.enabled, expiresAt: prefs.outOfOfficeProxy?.expiresAt } }).catch(() => {});
            return { ...prefs, outOfOfficeProxy: prefs.outOfOfficeProxy ?? { enabled: false } };
        });

        // 1. Member self-service preferences (read: Web/Device/Session; write: Web ONLY)
        scope.get('/v1/lmc/liaison/prefs', async (req) => {
            const actor = await requireActor(req);
            const prefs = store.getPrefs(actor.id);
            return {
                adminAllowed: actor.teamLiaisonEnabled,
                prefs,
                effective: {
                    enabled: actor.teamLiaisonEnabled && prefs.enabled,
                    autoReadOnlyReply: actor.teamLiaisonEnabled && prefs.enabled && prefs.autoReadOnlyReply,
                    shareWorkDigest: actor.teamLiaisonEnabled && prefs.enabled && prefs.shareWorkDigest,
                },
            };
        });

        scope.patch('/v1/lmc/liaison/prefs', { bodyLimit: 16_384 }, async (req) => {
            const actor = await requireActor(req, { webOnly: true });
            const patch = parseInput(prefsPatchSchema, req.body);
            const { prefs, escalated } = store.patchPrefs(actor.id, patch, now());
            flushStaleResults({ escalated, expired: [] });
            void deps.audit?.({
                actorId: actor.id,
                targetId: actor.id,
                action: 'liaison.prefs.update',
                after: { enabled: prefs.enabled, autoReadOnlyReply: prefs.autoReadOnlyReply, shareWorkDigest: prefs.shareWorkDigest,
                    outOfOfficeProxy: prefs.outOfOfficeProxy?.enabled, expiresAt: prefs.outOfOfficeProxy?.expiresAt },
            }).catch(() => {});
            return {
                adminAllowed: actor.teamLiaisonEnabled,
                prefs,
                effective: {
                    enabled: actor.teamLiaisonEnabled && prefs.enabled,
                    autoReadOnlyReply: actor.teamLiaisonEnabled && prefs.enabled && prefs.autoReadOnlyReply,
                    shareWorkDigest: actor.teamLiaisonEnabled && prefs.enabled && prefs.shareWorkDigest,
                },
            };
        });

        // 2. Open colleague & open-work directory (strictly sanitized, excludes private/isolated sessions)
        scope.get('/v1/lmc/liaison/directory', async (req) => {
            const actor = await requireActor(req, { requireLiaison: true });
            const query = parseInput(directoryQuerySchema, req.query ?? {});
            const includeSelf = query.includeSelf === '1' || query.includeSelf === 'true';
            const [members, liveSessionIds] = await Promise.all([
                deps.listMembers(),
                deps.listLiveSessionIds().catch(() => new Set<string>()),
            ]);
            const allDigests = store.listDigests(now());
            const digestsByAccount = new Map<string, OpenWorkDigestRecord[]>();
            for (const d of allDigests) {
                const list = digestsByAccount.get(d.accountId) ?? [];
                list.push({
                    ...d,
                    status: liveSessionIds.has(d.sessionId) ? d.status : 'offline',
                });
                digestsByAccount.set(d.accountId, list);
            }

            const q = query.q ?? '';
            const colleagues = [];
            for (const member of members) {
                if (!includeSelf && member.accountId === actor.id) continue;
                if (!member.teamLiaisonEnabled) continue;
                const memberPrefs = store.getPrefs(member.accountId);
                if (!memberPrefs.enabled) continue;
                if (!matchesDepartment(query.department, member.department)) continue;

                const memberDigests = memberPrefs.shareWorkDigest
                    ? (digestsByAccount.get(member.accountId) ?? []).slice(0, 8)
                    : [];
                const memberMatches = matchesSearch(q, [
                    member.displayName,
                    member.username,
                    member.department,
                    ...memberDigests.flatMap((d) => [d.title, d.project, d.summary, ...d.tags]),
                ]);
                if (!memberMatches) continue;

                const matchingDigests = q.trim()
                    ? memberDigests.filter((d) =>
                        matchesSearch(q, [member.displayName, member.department, d.title, d.project, d.summary, ...d.tags]),
                    )
                    : memberDigests;
                const shownDigests = matchingDigests.length > 0 ? matchingDigests : memberDigests.slice(0, 4);

                colleagues.push({
                    accountId: member.accountId,
                    username: member.username,
                    displayName: member.displayName,
                    department: member.department,
                    avatarUrl: member.avatarUrl,
                    hasActiveSession: member.hasActiveSession,
                    autoReadOnlyReply: memberPrefs.autoReadOnlyReply,
                    openWork: shownDigests.map((d) => ({
                        sessionId: d.sessionId,
                        title: d.title,
                        project: d.project,
                        engine: d.engine,
                        status: d.status,
                        summary: d.summary,
                        tags: d.tags,
                        updatedAt: d.updatedAt,
                    })),
                });
            }

            colleagues.sort((a, b) => {
                if (a.hasActiveSession !== b.hasActiveSession) return a.hasActiveSession ? -1 : 1;
                if (a.openWork.length !== b.openWork.length) return b.openWork.length - a.openWork.length;
                return a.displayName.localeCompare(b.displayName, 'zh-Hans-CN');
            });

            return {
                available: true,
                colleagues,
            };
        });

        // 3. Publish / revoke a session's open non-private work digest
        scope.put('/v1/lmc/liaison/directory', { bodyLimit: 16_384 }, async (req) => {
            const actor = await requireActor(req);
            const body = parseInput(upsertDigestSchema, req.body);
            if (actor.scopedSessionId && body.sessionId !== actor.scopedSessionId) {
                throw new AccessError(403, 'forbidden', '会话凭证只能更新自身工作摘要');
            }
            if (!(await deps.ownsSession(actor.id, body.sessionId))) {
                throw new AccessError(404, 'not_found', '会话不存在或不属于当前账号');
            }
            const prefs = store.getPrefs(actor.id);
            if (!actor.teamLiaisonEnabled || !prefs.enabled || !prefs.shareWorkDigest) {
                store.deleteDigest(body.sessionId, actor.id, now());
                return { published: false, reason: 'sharing_disabled' };
            }
            const digest = store.upsertDigest({ ...body, accountId: actor.id }, now());
            return { published: true, digest };
        });

        scope.delete<{ Params: { sessionId: string } }>('/v1/lmc/liaison/directory/:sessionId', {
            // Older agents sent JSON headers with no body. Fastify rejects empty
            // JSON before reaching authentication or the idempotent delete.
            onRequest: async req => {
                if (!req.headers['transfer-encoding'] && (!req.headers['content-length'] || req.headers['content-length'] === '0')) {
                    delete req.headers['content-type'];
                }
            },
        }, async (req) => {
            const actor = await requireActor(req);
            const sessionId = parseInput(SAFE_ID, req.params.sessionId);
            if (actor.scopedSessionId && sessionId !== actor.scopedSessionId) {
                throw new AccessError(403, 'forbidden', '会话凭证只能撤销自身工作摘要');
            }
            const removed = store.deleteDigest(sessionId, actor.id, now());
            return { revoked: removed, removed }; // Preserve the legacy response field.
        });

        // 4. Create colleague liaison request (`readonly_query` vs `coordinate`)
        scope.post('/v1/lmc/liaison/requests', { bodyLimit: 32_768 }, async (req) => {
            const actor = await requireActor(req, { requireLiaison: true });
            sweepAndFlush();
            if (!allow(`liaison-create:${actor.id}`, 40)) {
                throw new AccessError(429, 'rate_limit', '发起协同请求过于频繁，请稍后再试');
            }
            const body = parseInput(createRequestSchema, req.body);
            if (body.toAccountId === actor.id) {
                throw new AccessError(400, 'self_target', '无需向自己发起同事互联，请直接使用跨会话工具');
            }
            const fromSessionId = actor.scopedSessionId ?? body.fromSessionId ?? null;
            if (fromSessionId && !(await deps.ownsSession(actor.id, fromSessionId))) {
                throw new AccessError(404, 'not_found', '来源会话不存在或不属于当前账号');
            }
            const derivedHop = store.deriveOutboundHop(actor.id, fromSessionId, now());
            if (derivedHop > LIAISON_MAX_HOPS) {
                throw new AccessError(429, 'liaison_hop_limit_exceeded', '同事 AI 互联链式转交已达最大跳数限制');
            }

            const target = await deps.loadActor(body.toAccountId);
            if (!target || !target.enabled || (target.role !== 'admin' && target.approvalPending)) {
                throw new AccessError(404, 'target_unavailable', '目标同事账号不可用');
            }
            if (!target.teamLiaisonEnabled) {
                throw new AccessError(403, 'target_liaison_disabled', '目标同事当前未开放团队 AI 互联');
            }
            const targetPrefs = store.getPrefs(target.id);
            if (!targetPrefs.enabled) {
                throw new AccessError(403, 'target_liaison_disabled', '目标同事已关闭团队 AI 互联接收');
            }

            // Pick and verify the exact target open session (must be live for pending_auto).
            let resolvedTargetDigest: OpenWorkDigestRecord | null = null;
            let pinnedSessionLive = false;
            if (body.targetSessionId) {
                const digest = store.findDigest(body.targetSessionId);
                if (!digest || digest.accountId !== target.id || !targetPrefs.shareWorkDigest) {
                    throw new AccessError(404, 'target_session_not_open', '目标会话未对外开放工作摘要或已设为私密隔离');
                }
                resolvedTargetDigest = digest;
                pinnedSessionLive = await deps.isSessionLive(target.id, digest.sessionId).catch(() => false);
            } else if (targetPrefs.shareWorkDigest) {
                const targetDigests = store.listDigests(now()).filter((d) => d.accountId === target.id);
                if (targetDigests.length > 0) {
                    const liveSet = await deps.listLiveSessionIds([target.id]).catch(() => new Set<string>());
                    const liveDigest = targetDigests.find((d) => liveSet.has(d.sessionId));
                    if (liveDigest) {
                        resolvedTargetDigest = liveDigest;
                        pinnedSessionLive = true;
                    } else {
                        resolvedTargetDigest = targetDigests[0];
                        pinnedSessionLive = false;
                    }
                }
            }

            // Pre-screen BOTH raw and exact scrubbed colleague prompt BEFORE storing, so blocked text
            // never enters the target session's encrypted message outbox.
            screenLiaisonPrompt(
                [
                    { raw: body.subject, maxChars: 120, allowNewlines: false },
                    { raw: body.question, maxChars: 2_000, allowNewlines: true },
                    { raw: body.contextSnippet ?? null, maxChars: 600, allowNewlines: true },
                ],
                { engine: resolvedTargetDigest?.engine ?? null, actorRole: target.role },
            );

            const kind: LiaisonRequestKind = body.kind === 'action_request' ? 'coordinate' : body.kind;
            const offlineEnabled = activeProxy(targetPrefs.outOfOfficeProxy, now());
            const query = [body.subject, body.question, body.contextSnippet].join(' ');
            const online = () => deps.hasOnlineSession ? deps.hasOnlineSession(target.id)
                : deps.listLiveSessionIds([target.id]).then(ids => ids.size > 0);
            let offline: { answer: string | null } | undefined;
            if (offlineEnabled && !pinnedSessionLive && !await online()) {
                const sensitivity = workSensitivity(query);
                if (sensitivity === 'hard') {
                    void deps.audit?.({ actorId: actor.id, targetId: target.id, action: 'liaison.proxy.blocked',
                        after: { outOfOfficeProxy: true, kind } }).catch(() => {});
                    throw new AccessError(403, 'sensitive_proxy_query', '离线代答不处理敏感信息');
                }
                offline = { answer: null };
                if (kind === 'readonly_query' && sensitivity === 'safe' && !requiresOwner(query, body.question)
                    && targetPrefs.shareWorkDigest && targetPrefs.autoReadOnlyReply) {
                    const publishedIds = store.listDigests(now()).filter(d => d.accountId === target.id
                        && (!body.targetSessionId || body.targetSessionId === d.sessionId)).map(d => d.sessionId);
                    const eligible = publishedIds.length
                        ? await deps.readOfflineWork?.(target.id, body.targetSessionId, publishedIds).catch(() => []) ?? [] : [];
                    // Recheck live presence, account access and current policy after the asynchronous source reads.
                    const [active, liveTarget] = await Promise.all([online(), deps.loadActor(target.id)]);
                    if (!liveTarget?.enabled || !liveTarget.teamLiaisonEnabled || (liveTarget.role !== 'admin' && liveTarget.approvalPending))
                        throw new AccessError(403, 'target_unavailable', '目标同事当前不可用');
                    const publishedById = new Map(store.listDigests(now()).filter(d => d.accountId === target.id).map(d => [d.sessionId, d]));
                    const lines: string[] = [];
                    for (const { sessionId } of eligible) {
                        const digest = publishedById.get(sessionId);
                        if (!digest || !publishedIds.includes(sessionId)) continue;
                        const text = [digest.title, digest.summary].filter(Boolean).join('：');
                        if (!text || sensitiveWork(text)) continue;
                        const safe = scrubLiaisonText(text, 420);
                        if (safe && !sensitiveWork(safe)) lines.push(safe);
                    }
                    const terms = query.toLowerCase().match(/[a-z0-9]{2,}|[\u4e00-\u9fff]{2}/g) ?? [];
                    const score = (s: string) => terms.filter(t => s.toLowerCase().includes(t)).length;
                    const best = lines.sort((a,b) => score(b) - score(a))[0];
                    const current = store.getPrefs(target.id);
                    if (best && !active && current.enabled && current.shareWorkDigest && current.autoReadOnlyReply
                        && activeProxy(current.outOfOfficeProxy, now())) {
                        const answer = ['离线代答（工作摘要）', current.outOfOfficeProxy?.note, best].filter(Boolean).join('\n');
                        if (!sensitiveWork(answer)) {
                            screenLiaisonPrompt([{ raw: answer, maxChars: 4000, allowNewlines: true }], { actorRole: actor.role });
                            offline.answer = answer;
                        }
                    }
                }
            }
            const canAutoReadOnly =
                kind === 'readonly_query'
                && targetPrefs.autoReadOnlyReply
                && resolvedTargetDigest !== null
                && pinnedSessionLive;
            const initialStatus = offline?.answer ? 'answered' : canAutoReadOnly ? 'pending_auto' : 'awaiting_owner_approval';
            const fallbackDigest = !offline && resolvedTargetDigest
                ? `${resolvedTargetDigest.title}${resolvedTargetDigest.project ? `（${resolvedTargetDigest.project}）` : ''}${resolvedTargetDigest.summary ? `：${resolvedTargetDigest.summary}` : ''}`
                : null;

            const { record, duplicate } = store.createRequest({
                clientRequestId: body.clientRequestId ?? null,
                kind,
                status: initialStatus,
                offline,
                hop: derivedHop,
                fromAccountId: actor.id,
                fromSessionId,
                fromDisplayName: actor.displayName,
                fromDepartment: actor.department,
                toAccountId: target.id,
                toDisplayName: target.displayName,
                toDepartment: target.department,
                targetSessionId: resolvedTargetDigest?.sessionId ?? null,
                subject: body.subject,
                question: body.question,
                contextSnippet: body.contextSnippet ?? null,
                fallbackDigest,
                fallbackDigestSessionId: resolvedTargetDigest?.sessionId ?? null,
            }, now());

            if (!duplicate) {
                deps.notifyRealtime?.([actor.id, target.id]);
                if (record.answerSource === 'ai_ooo_readonly') {
                    void deps.onAutoAnswered?.(record).catch(() => {});
                    void deps.onReplyReceived?.(record).catch(() => {});
                }
                if (record.status === 'awaiting_owner_approval') {
                    void deps.onApprovalRequired?.(record).catch((err) => {
                        log(`[liaison] approval notify failed: ${err instanceof Error ? err.message : 'unknown'}`);
                    });
                }
                void deps.audit?.({
                    actorId: actor.id,
                    targetId: target.id,
                    action: 'liaison.request.create',
                    after: { id: record.id, kind: record.kind, status: record.status, hop: record.hop, answerSource: record.answerSource,
                        outOfOfficeProxy: record.outOfOfficeProxy, outOfOfficeEscalated: record.outOfOfficeEscalated },
                }).catch(() => {});
            }

            return {
                request: await viewRequest(record, actor.id),
                duplicate,
                routing: record.answerSource === 'ai_ooo_readonly' ? 'ai_ooo_readonly' : record.status === 'pending_auto'
                    ? 'auto_readonly_dispatched'
                    : (kind === 'coordinate' ? 'awaiting_owner_confirmation' : 'target_offline_or_manual_approval'),
            };
        });

        // 5. List, inspect, and cancel caller's liaison requests
        scope.get('/v1/lmc/liaison/requests', async (req) => {
            const actor = await requireActor(req);
            sweepAndFlush();
            const query = parseInput(listRequestsQuerySchema, req.query ?? {});
            const memberById = await loadMemberDirectoryMap();
            const isAccountAdminAllowed = (accountId: string) => memberById.get(accountId)?.teamLiaisonEnabled === true;
            const list = store.listRequestsForAccount(actor.id, {
                direction: query.direction ?? 'all',
                limit: query.limit ?? 50,
                isAccountAdminAllowed,
            });
            return {
                ...list,
                items: list.items.map((item) => hydrateRequestView(item, memberById)),
            };
        });

        scope.get<{ Params: { id: string } }>('/v1/lmc/liaison/requests/:id', async (req) => {
            const actor = await requireActor(req);
            sweepAndFlush();
            const id = parseInput(SAFE_ID, req.params.id);
            const rec = store.getRequest(id);
            if (!rec || (rec.fromAccountId !== actor.id && rec.toAccountId !== actor.id)) {
                throw new AccessError(404, 'not_found', '互联请求不存在或无权查看');
            }
            return { request: await viewRequest(rec, actor.id) };
        });

        scope.post<{ Params: { id: string } }>('/v1/lmc/liaison/requests/:id/cancel', async (req) => {
            const actor = await requireActor(req);
            sweepAndFlush();
            const id = parseInput(SAFE_ID, req.params.id);
            const updated = store.cancelOutgoingRequest(id, actor.id, now());
            deps.notifyRealtime?.([updated.fromAccountId, updated.toAccountId]);
            void deps.audit?.({
                actorId: actor.id,
                targetId: updated.toAccountId,
                action: 'liaison.request.cancel',
                after: { id: updated.id, status: updated.status },
            }).catch(() => {});
            return { request: await viewRequest(updated, actor.id) };
        });

        // 6. Session inbox poll (claim lease + digestPresent sync) + explicit ACK
        scope.get('/v1/lmc/liaison/inbox', async (req) => {
            const actor = await requireActor(req);
            const query = parseInput(sessionInboxQuerySchema, req.query ?? {});
            if (actor.scopedSessionId && query.sessionId !== actor.scopedSessionId) {
                throw new AccessError(403, 'forbidden', '会话凭证只能拉取自身互联收件箱');
            }
            if (!(await deps.ownsSession(actor.id, query.sessionId))) {
                throw new AccessError(404, 'not_found', '会话不存在或不属于当前账号');
            }
            const memberById = await loadMemberDirectoryMap();
            const isAccountAdminAllowed = (accountId: string) => memberById.get(accountId)?.teamLiaisonEnabled === true;
            const res = store.claimSessionInbox(
                actor.id,
                query.sessionId,
                { adminAllowed: actor.teamLiaisonEnabled, isAccountAdminAllowed },
                now(),
            );
            flushStaleResults(res);
            return {
                inboundTasks: res.inboundTasks.map((item) => hydrateRequestView(item, memberById)),
                outboundReplies: res.outboundReplies.map((item) => hydrateRequestView(item, memberById)),
                digestPresent: res.digestPresent,
                needsRepublish: res.needsRepublish,
            };
        });

        scope.post('/v1/lmc/liaison/inbox/ack', { bodyLimit: 16_384 }, async (req) => {
            const actor = await requireActor(req);
            const body = parseInput(sessionInboxAckSchema, req.body);
            if (actor.scopedSessionId && body.sessionId !== actor.scopedSessionId) {
                throw new AccessError(403, 'forbidden', '会话凭证只能确认自身互联收件箱');
            }
            if (!(await deps.ownsSession(actor.id, body.sessionId))) {
                throw new AccessError(404, 'not_found', '会话不存在或不属于当前账号');
            }
            return store.ackSessionInbox(actor.id, body.sessionId, {
                inboundIds: body.inboundIds,
                outboundIds: body.outboundIds,
            }, now());
        });

        // 7. Target session submits AI reply or escalates a disguised write/coordination ask to owner
        scope.post<{ Params: { id: string } }>('/v1/lmc/liaison/requests/:id/reply', { bodyLimit: 32_768 }, async (req) => {
            const actor = await requireActor(req);
            sweepAndFlush();
            const id = parseInput(SAFE_ID, req.params.id);
            const body = parseInput(sessionReplySchema, req.body);
            if (actor.scopedSessionId && body.sessionId !== actor.scopedSessionId) {
                throw new AccessError(403, 'forbidden', '会话凭证只能代表自身会话回复');
            }
            if (!(await deps.ownsSession(actor.id, body.sessionId))) {
                throw new AccessError(404, 'not_found', '会话不存在或不属于当前账号');
            }
            if (body.action === 'reply' && body.answer?.trim()) {
                const existing = store.getRequest(id);
                const requester = existing ? await deps.loadActor(existing.fromAccountId).catch(() => null) : null;
                screenLiaisonPrompt(
                    [{ raw: body.answer, maxChars: 4_000, allowNewlines: true }],
                    { actorRole: requester?.role ?? 'member' },
                );
            }
            const updated = store.submitSessionReply({
                requestId: id,
                actorAccountId: actor.id,
                sessionId: body.sessionId,
                adminAllowed: actor.teamLiaisonEnabled,
                action: body.action,
                answer: body.answer,
                reason: body.reason,
            }, now());

            deps.notifyRealtime?.([updated.fromAccountId, updated.toAccountId]);
            if (updated.status === 'awaiting_owner_approval') {
                void deps.onApprovalRequired?.(updated).catch(() => {});
            } else if (updated.status === 'answered') {
                if (updated.answerSource === 'ai_auto_readonly') {
                    void deps.onAutoAnswered?.(updated).catch(() => {});
                }
                void deps.onReplyReceived?.(updated).catch(() => {});
            }
            void deps.audit?.({
                actorId: actor.id,
                targetId: updated.fromAccountId,
                action: body.action === 'escalate_to_owner' ? 'liaison.request.escalate' : 'liaison.request.reply',
                after: { id: updated.id, status: updated.status, answerSource: updated.answerSource },
            }).catch(() => {});

            return { request: await viewRequest(updated, actor.id) };
        });

        // 8. Owner Web-ONLY decision (`approve_ai` / `manual_reply` / `decline`)
        scope.post<{ Params: { id: string } }>('/v1/lmc/liaison/requests/:id/decision', { bodyLimit: 32_768 }, async (req) => {
            const actor = await requireActor(req, { webOnly: true });
            const id = parseInput(SAFE_ID, req.params.id);
            const body = parseInput(ownerDecisionSchema, req.body);
            const updated = await applyOwnerDecisionForActor(actor, id, body);
            return { request: await viewRequest(updated, actor.id) };
        });

        // 9. Executive & Admin Cross-Team Global Intelligence (full admin is completely unrestricted; executive gets curated read-only non-admin view)
        scope.get('/v1/lmc/executive/intelligence', async (req) => {
            const actor = await requireActor(req);
            const isFullAdmin = actor.role === 'admin';
            const canReadMemberSessions = isFullAdmin || actor.role === 'executive';
            const hasExecutiveAccess = canReadMemberSessions || actor.executiveBriefing === true;
            const query = parseInput(executiveIntelQuerySchema, req.query ?? {});
            const explicitSources = query.sources !== undefined && query.sources.trim().length > 0;
            const rawTokens = explicitSources ? query.sources!.split(',').map((s) => s.trim()).filter(Boolean) : [];
            const specialistOnly = actor.role === 'co_admin' && query.identityFilter !== 'human'
                && (!explicitSources || rawTokens.every(t => t === 'member_sessions'));
            if (!hasExecutiveAccess && !specialistOnly) {
                if (rawTokens.includes('member_sessions') && deps.audit) {
                    await deps.audit({
                        actorId: actor.id,
                        targetId: 'executive_intelligence',
                        action: 'executive.member_session.denied',
                        after: { reason: 'executive_required', actorRole: actor.role },
                    });
                }
                throw new AccessError(403, 'executive_required', '仅管理员与高管可使用跨团队全局信息检索');
            }
            if (!isFullAdmin && !allow(`exec-intel:${actor.id}`, 60)) {
                throw new AccessError(429, 'rate_limit', '检索过于频繁，请稍后再试');
            }
            const q = query.q ?? '';
            const deptFilter = query.department;
            const memberFilter = query.member;
            const limit = isFullAdmin ? (query.limit ?? 20) : Math.min(query.limit ?? 8, 20);

            let requestedSources: Set<string>;
            if (explicitSources) {
                const invalid = rawTokens.filter((s) => !ALL_EXEC_SOURCES.has(s));
                if (rawTokens.length === 0 || invalid.length > 0) {
                    throw new AccessError(400, 'invalid_sources', '指定的数据源无效');
                }
                requestedSources = new Set(rawTokens);
            } else {
                requestedSources = ALL_EXEC_SOURCES;
            }
            if (explicitSources && requestedSources.has('member_sessions') && !canReadMemberSessions && !specialistOnly) {
                if (deps.audit) {
                    await deps.audit({
                        actorId: actor.id,
                        targetId: 'executive_intelligence',
                        action: 'executive.member_session.denied',
                        after: { reason: 'executive_role_required', actorRole: actor.role },
                    });
                }
                throw new AccessError(403, 'executive_role_required', '跨成员会话查阅仅限管理员与正式高管角色');
            }
            const want = (name: string) => {
                if (specialistOnly) return name === 'member_sessions';
                if (name === 'member_sessions' && !canReadMemberSessions) return false;
                return requestedSources.has(name);
            };

            const viewer = { accountId: actor.id, role: actor.role };
            const [members, liveSessionIds, rawKnowledge, rawRoutines, rawSharedSessions, rawSpecialists, rawResources, rawMemberSessions] = await Promise.all([
                deps.listMembers(),
                want('open_work_digests') ? deps.listLiveSessionIds().catch(() => new Set<string>()) : Promise.resolve(new Set<string>()),
                want('knowledge') && deps.listTeamKnowledge ? deps.listTeamKnowledge(viewer).catch(() => []) : Promise.resolve([]),
                want('briefings_routines') && deps.listTeamRoutineRecaps ? deps.listTeamRoutineRecaps(viewer).catch(() => []) : Promise.resolve([]),
                want('shared_sessions') && deps.listSharedSessionsForActor ? deps.listSharedSessionsForActor(actor.id, actor.tokenKind).catch(() => []) : Promise.resolve([]),
                want('specialists') && deps.listSpecialistsIntel ? deps.listSpecialistsIntel(viewer).catch(() => []) : Promise.resolve([]),
                want('resources') && deps.listExecutiveResources
                    ? deps.listExecutiveResources({ accountId: actor.id, role: actor.role, isExecutive: actor.role === 'admin' || actor.role === 'executive' || actor.executiveBriefing }).catch(() => [])
                    : Promise.resolve([]),
                want('member_sessions') && deps.listExecutiveMemberSessions
                    ? deps.listExecutiveMemberSessions({
                        identityFilter: specialistOnly ? 'specialist' : query.identityFilter ?? 'all',
                        viewerAccountId: actor.id,
                        viewerRole: actor.role,
                        query: q || undefined,
                        department: deptFilter,
                        member: memberFilter,
                        limit,
                    }).catch(() => [])
                    : Promise.resolve([]),
            ]);
            const memberById = new Map(members.map((m) => [m.accountId, m]));

            // Source 1: Team Knowledge & Shared Capabilities (audience-filtered & scrubbed BEFORE matching;
            // fairly balance curated shared-knowledge crystals alongside Marketplace capabilities)
            const matchedKnowledge = want('knowledge')
                ? rawKnowledge
                    .map((item) => ({
                        ...item,
                        name: scrubLiaisonText(item.name, 120, false),
                        description: scrubLiaisonText(item.description, 320, false),
                    }))
                    .filter((item) => matchesSearch(q, [item.name, item.description, item.searchText, item.authorName, item.kind]))
                    .map(({ searchText: _ignored, ...item }) => item)
                : [];
            const crystalHits = matchedKnowledge.filter((item) => item.kind === 'crystal').sort((a, b) => b.usageCount - a.usageCount);
            const capabilityHits = matchedKnowledge.filter((item) => item.kind !== 'crystal').sort((a, b) => b.usageCount - a.usageCount);
            const knowledgeItems = (() => {
                if (crystalHits.length === 0) return capabilityHits.slice(0, limit);
                if (capabilityHits.length === 0) return crystalHits.slice(0, limit);
                const crystalQuota = Math.min(crystalHits.length, Math.max(1, Math.ceil(limit / 2)));
                const capQuota = Math.min(capabilityHits.length, limit - crystalQuota);
                const remaining = limit - crystalQuota - capQuota;
                const extraCrystals = Math.min(crystalHits.length - crystalQuota, remaining);
                const extraCaps = Math.min(capabilityHits.length - capQuota, remaining - extraCrystals);
                return [
                    ...crystalHits.slice(0, crystalQuota + extraCrystals),
                    ...capabilityHits.slice(0, capQuota + extraCaps),
                ];
            })();

            // Source 2: Published Briefings & Opted-in Team Scheduled Routine Recaps (all text + kpis scrubbed)
            const briefingItems = want('briefings_routines')
                ? briefingStore.listIssues({ includeDrafts: false })
                    .filter((issue) => matchesSearch(q, [
                        issue.issueNumber,
                        issue.periodLabel,
                        issue.title,
                        issue.subtitle,
                        ...issue.kpis.map((k) => `${k.label} ${k.value} ${k.sub ?? ''}`),
                        ...issue.highlights.map((h) => `${h.title} ${h.summary} ${h.contributor ?? ''}`),
                        ...issue.digitalStaff.map((s) => `${s.name} ${s.role} ${s.duty}`),
                    ]))
                    .slice(0, limit)
                    .map((issue) => ({
                        id: issue.id,
                        issueNumber: issue.issueNumber,
                        periodLabel: issue.periodLabel,
                        title: scrubLiaisonText(issue.title, 120, false),
                        subtitle: issue.subtitle ? scrubLiaisonText(issue.subtitle, 200, false) : null,
                        publishedAt: issue.publishedAt ?? issue.updatedAt,
                        kpis: issue.kpis.slice(0, 4).map((k) => ({
                            label: scrubLiaisonText(k.label, 48, false),
                            value: scrubLiaisonText(k.value, 48, false),
                            ...(k.unit ? { unit: scrubLiaisonText(k.unit, 24, false) } : {}),
                            ...(k.sub ? { sub: scrubLiaisonText(k.sub, 80, false) } : {}),
                        })),
                        highlightTitles: issue.highlights.slice(0, 4).map((h) => scrubLiaisonText(h.title, 120, false)),
                    }))
                : [];

            const routineItems = want('briefings_routines')
                ? rawRoutines
                    .map((r) => ({
                        ...r,
                        title: scrubLiaisonText(r.title, 100, false),
                        lastSummary: r.lastSummary ? scrubLiaisonText(r.lastSummary, 220, false) : null,
                    }))
                    .filter((r) => matchesDepartment(deptFilter, r.department))
                    .filter((r) => matchesSearch(q, [r.title, r.ownerName, r.department, r.lastSummary]))
                    .sort((a, b) => (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0))
                    .slice(0, limit)
                : [];

            // Source 3: Community Plaza & Product Feedback (scrubbed)
            const communityItems = want('community_feedback')
                ? feedbackStore.list()
                    .filter((item) => matchesDepartment(deptFilter, item.authorDepartment))
                    .filter((item) => matchesSearch(q, [
                        item.title,
                        item.description,
                        item.authorName,
                        item.authorDepartment,
                        item.category,
                        item.status,
                        item.fixedInVersion,
                        ...item.comments.slice(-3).map((c) => c.body),
                    ]))
                    .sort((a, b) => b.updatedAt - a.updatedAt)
                    .slice(0, limit)
                    .map((item) => ({
                        id: item.id,
                        board: item.board,
                        category: item.category,
                        status: item.status,
                        fixedInVersion: item.fixedInVersion,
                        featured: item.featured,
                        title: scrubLiaisonText(item.title, 120, false),
                        excerpt: scrubLiaisonText(item.description, 220, false),
                        authorName: item.authorName,
                        department: item.authorDepartment,
                        upvotes: item.voterIds.length,
                        commentCount: item.comments.length,
                        updatedAt: item.updatedAt,
                    }))
                : [];

            // Source 4: Explicitly Shared Sessions visible to this executive/admin (honors real authKind!)
            const sharedSessionItems = want('shared_sessions')
                ? rawSharedSessions
                    .filter((s) => matchesDepartment(deptFilter, s.department))
                    .filter((s) => matchesSearch(q, [s.ownerName, s.department, s.sessionId]))
                    .sort((a, b) => b.updatedAt - a.updatedAt)
                    .slice(0, limit)
                : [];

            // Source 5: Project-Scoped Open Non-Private Work Session Digests
            const openWorkItems = want('open_work_digests')
                ? store.listDigests(now())
                    .filter((d) => {
                        const owner = memberById.get(d.accountId);
                        if (!owner || !owner.teamLiaisonEnabled) return false;
                        const prefs = store.getPrefs(d.accountId);
                        if (!prefs.enabled || !prefs.shareWorkDigest) return false;
                        if (!matchesDepartment(deptFilter, owner.department)) return false;
                        return matchesSearch(q, [owner.displayName, owner.department, d.title, d.project, d.summary, ...d.tags]);
                    })
                    .slice(0, limit)
                    .map((d) => {
                        const owner = memberById.get(d.accountId)!;
                        const prefs = store.getPrefs(d.accountId);
                        return {
                            sessionId: d.sessionId,
                            accountId: d.accountId,
                            ownerName: owner.displayName,
                            department: owner.department,
                            title: d.title,
                            project: d.project,
                            engine: d.engine,
                            status: liveSessionIds.has(d.sessionId) ? d.status : 'offline',
                            summary: d.summary,
                            tags: d.tags,
                            updatedAt: d.updatedAt,
                            canAskLiaison: prefs.enabled && owner.teamLiaisonEnabled,
                            autoReadOnlyReply: prefs.autoReadOnlyReply,
                        };
                    })
                : [];

            // Source 6: On-Duty Digital Specialists & Public Deliverable Ledger
            const specialistItems = want('specialists')
                ? rawSpecialists
                    .map((s) => ({
                        ...s,
                        name: scrubLiaisonText(s.name, 48, false),
                        role: scrubLiaisonText(s.role, 48, false),
                        duty: scrubLiaisonText(s.duty, 120, false),
                        lastSummary: s.lastSummary ? scrubLiaisonText(s.lastSummary, 200, false) : null,
                    }))
                    .filter((s) => matchesSearch(q, [s.name, s.role, s.duty, s.lastSummary, s.latestDeliverable?.label]))
                    .slice(0, limit)
                : [];

            // Source 7: Team Resource Center (reports, dashboards, tools, links)
            const scrubResourceUrl = (rawUrl: string): string => {
                if (!rawUrl || rawUrl.startsWith('/')) return rawUrl;
                try {
                    const u = new URL(rawUrl);
                    const sensitiveKeyRe = /(?:^|[_-])(token|key|secret|auth|sig|signature|pass|password|passwd|pwd|apikey|ticket|code|session|jwt|bearer|cred|credential|credentials)(?:$|[_-])/i;
                    const isSensitiveKey = (rawKey: string): boolean => {
                        const decamel = rawKey.replace(/([a-z0-9])([A-Z])/g, '$1_$2');
                        return sensitiveKeyRe.test(decamel);
                    };
                    let changed = false;
                    for (const k of [...u.searchParams.keys()]) {
                        if (isSensitiveKey(k)) {
                            u.searchParams.set(k, '[REDACTED]');
                            changed = true;
                        }
                    }
                    if (u.hash && u.hash.length > 1) {
                        const rawHash = u.hash.slice(1);
                        const qIdx = rawHash.indexOf('?');
                        const hashPrefix = qIdx >= 0 ? rawHash.slice(0, qIdx + 1) : '';
                        const hashParams = qIdx >= 0 ? rawHash.slice(qIdx + 1) : rawHash;
                        if (hashParams.includes('=')) {
                            let hashChanged = false;
                            const scrubbedParts = hashParams.split('&').map((part) => {
                                const eq = part.indexOf('=');
                                if (eq <= 0) return part;
                                const k = part.slice(0, eq);
                                if (isSensitiveKey(k)) {
                                    hashChanged = true;
                                    changed = true;
                                    return `${k}=[REDACTED]`;
                                }
                                return part;
                            });
                            if (hashChanged) u.hash = `#${hashPrefix}${scrubbedParts.join('&')}`;
                        }
                    }
                    return changed ? u.href : rawUrl;
                } catch {
                    return scrubLiaisonText(rawUrl, 512, false);
                }
            };
            const resourceItems = want('resources')
                ? rawResources
                    .map((r) => ({
                        ...r,
                        name: scrubLiaisonText(r.name, 120, false),
                        description: scrubLiaisonText(r.description, 240, false),
                        conclusion: r.conclusion ? scrubLiaisonText(r.conclusion, 280, false) : null,
                        ownerName: scrubLiaisonText(r.ownerName, 60, false),
                        url: scrubResourceUrl(r.url),
                    }))
                    .filter((r) => matchesSearch(q, [r.name, r.project, r.type, r.description, r.conclusion, r.ownerName]))
                    .sort((a, b) => {
                        if (a.pinnedGlobally !== b.pinnedGlobally) return a.pinnedGlobally ? -1 : 1;
                        if (a.submittedToExecutive !== b.submittedToExecutive) return a.submittedToExecutive ? -1 : 1;
                        return b.updatedAt - a.updatedAt;
                    })
                    .slice(0, limit)
                : [];

            // Source 8: Team Member AI Sessions (full admin sees ALL accounts & sessions unmasked; executive sees non-admin non-confidential scrubbed)
            const memberSessionItems = want('member_sessions')
                ? rawMemberSessions
                    .filter(s => specialistOnly ? s.identityKind === 'specialist'
                        : !query.identityFilter || query.identityFilter === 'all' || (s.identityKind ?? 'human') === query.identityFilter)
                    .filter((s) => isFullAdmin || s.ownerRole !== 'admin')
                    .map((s) => (isFullAdmin
                        ? {
                            ...s,
                            ownerName: s.ownerName.slice(0, 80),
                            title: s.title.slice(0, 200),
                            summary: s.summary ? s.summary.slice(0, 600) : null,
                            project: s.project ? s.project.slice(0, 200) : null,
                            engine: s.engine.slice(0, 48) || 'agent',
                        }
                        : {
                            ...s,
                            ownerName: scrubLiaisonText(s.ownerName, 60, false),
                            title: scrubLiaisonText(s.title, 120, false),
                            summary: s.summary ? scrubLiaisonText(s.summary, 320, false) : null,
                            project: s.project ? scrubLiaisonText(s.project, 120, false) : null,
                            engine: scrubLiaisonText(s.engine, 32, false) || 'agent',
                        }))
                    .slice(0, limit)
                : [];

            const intelAuditPayload = {
                actorId: actor.id,
                targetId: 'executive_intelligence',
                action: 'executive.intelligence.query',
                after: {
                    hasQuery: Boolean(q.trim()),
                    department: deptFilter ?? null,
                    member: memberFilter ?? null,
                    includedMemberSessions: want('member_sessions'),
                    counts: {
                        knowledge: knowledgeItems.length,
                        briefings: briefingItems.length,
                        routines: routineItems.length,
                        community: communityItems.length,
                        sharedSessions: sharedSessionItems.length,
                        openWork: openWorkItems.length,
                        specialists: specialistItems.length,
                        resources: resourceItems.length,
                        memberSessions: memberSessionItems.length,
                    },
                },
            };
            if (want('member_sessions') && deps.audit) {
                await deps.audit(intelAuditPayload);
            } else {
                void deps.audit?.(intelAuditPayload).catch(() => {});
            }

            return {
                generatedAt: now(),
                query: q.trim(),
                department: deptFilter?.trim() || null,
                member: memberFilter?.trim() || null,
                sources: {
                    knowledge: {
                        label: '团队能力与知识沉淀',
                        sharedAllHint: crystalHits.length > 0
                            ? '已同步接入团队共享知识结晶，支持直接检索与在决策台展开全文。'
                            : '如当前会话已挂载 Nowledge Mem 团队共享空间，可一并检索 shared-all 团队知识沉淀。',
                        items: knowledgeItems,
                    },
                    briefingsRoutines: {
                        label: '周报战报与定时巡检',
                        briefings: briefingItems,
                        routines: routineItems,
                    },
                    communityFeedback: {
                        label: '社区广场与产品反馈',
                        items: communityItems,
                    },
                    sharedSessions: {
                        label: '团队共享会话',
                        items: sharedSessionItems,
                    },
                    openWorkDigests: {
                        label: '成员开放工作进展',
                        items: openWorkItems,
                    },
                    specialists: {
                        label: '数字专员与公开台账',
                        items: specialistItems,
                    },
                    resources: {
                        label: '团队资源中心',
                        items: resourceItems,
                    },
                    memberSessions: {
                        label: '全员 AI 会话上下文',
                        items: memberSessionItems,
                    },
                },
            };
        });

        // 10. Executive & Admin Read-Only Member Session Transcript Drill-Down
        scope.get<{ Params: { id: string } }>('/v1/lmc/executive/member-sessions/:id/transcript', async (req) => {
            const actor = await requireActor(req);
            const sessionId = parseInput(SAFE_ID, req.params.id);
            const isFullAdmin = actor.role === 'admin';
            const recordDeniedAudit = async (reason: string) => {
                if (!deps.audit) return;
                await deps.audit({
                    actorId: actor.id,
                    targetId: sessionId,
                    action: 'executive.member_session.denied',
                    after: { reason, actorRole: actor.role },
                });
            };
            if (!isFullAdmin && actor.role !== 'executive' && actor.role !== 'co_admin') {
                await recordDeniedAudit('executive_role_required');
                throw new AccessError(403, 'executive_role_required', '跨成员会话全文查阅仅限管理员与正式高管角色');
            }
            if (!isFullAdmin && !allow(`exec-intel:${actor.id}`, 60)) {
                await recordDeniedAudit('rate_limit');
                throw new AccessError(429, 'rate_limit', '检索过于频繁，请稍后再试');
            }
            const query = parseInput(executiveTranscriptQuerySchema, req.query ?? {});
            const effectiveLimit = isFullAdmin ? (query.limit ?? 60) : Math.min(query.limit ?? 36, 80);
            if (!deps.readExecutiveMemberSessionTranscript) {
                throw new AccessError(501, 'not_configured', '跨成员会话查阅服务尚未启用');
            }
            let result: ExecutiveMemberSessionTranscriptResult | null;
            try {
                result = await deps.readExecutiveMemberSessionTranscript({
                    viewerAccountId: actor.id,
                    viewerRole: actor.role,
                    sessionId,
                    limit: effectiveLimit,
                    beforeSeq: query.before_seq,
                });
            } catch (err) {
                const reason = err instanceof AccessError ? err.code : 'read_failed';
                await recordDeniedAudit(reason);
                throw err;
            }
            if (!result) {
                await recordDeniedAudit('session_not_found');
                throw new AccessError(404, 'session_not_found', '目标会话不存在或不可查阅');
            }
            if (actor.role === 'co_admin' && result.session.identityKind !== 'specialist') {
                await recordDeniedAudit('executive_role_required');
                throw new AccessError(403, 'executive_role_required', '仅可查阅权限内的数字员工会话');
            }
            if (!isFullAdmin && result.session.ownerRole === 'admin') {
                await recordDeniedAudit('admin_session_protected');
                throw new AccessError(403, 'admin_session_protected', '管理员个人会话受保护，不在高管跨成员查阅范围内');
            }
            const outputTurns = isFullAdmin
                ? result.turns
                : result.turns.map((turn) => ({
                    ...turn,
                    text: scrubLiaisonText(turn.text, 1_200, true),
                    ...(Array.isArray(turn.tools)
                        ? { tools: turn.tools.map((tool) => scrubLiaisonText(tool, 64, false)).filter(Boolean) }
                        : {}),
                }));
            if (deps.audit) {
                await deps.audit({
                    actorId: actor.id,
                    targetId: sessionId,
                    action: 'executive.member_session.read',
                    after: {
                        targetAccountId: result.session.accountId,
                        targetRole: result.session.ownerRole,
                        turnsReturned: outputTurns.length,
                        beforeSeq: query.before_seq ?? null,
                    },
                });
            }
            return {
                session: isFullAdmin
                    ? result.session
                    : {
                        ...result.session,
                        ownerName: scrubLiaisonText(result.session.ownerName, 60, false),
                        title: scrubLiaisonText(result.session.title, 120, false),
                        summary: result.session.summary ? scrubLiaisonText(result.session.summary, 320, false) : null,
                        project: result.session.project ? scrubLiaisonText(result.session.project, 120, false) : null,
                        engine: scrubLiaisonText(result.session.engine, 32, false) || 'agent',
                    },
                turns: outputTurns,
                hasMore: result.hasMore,
                oldestSeq: result.oldestSeq,
            };
        });
    });

    return { applyOwnerDecision: applyOwnerDecisionForActor };
}
