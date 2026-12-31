import { createInFlightAdmission } from '@/app/api/bodyLimits';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError, type AccountRole } from '../access/policy';
import { parseRuntimeScope } from '../access/runtimeScope';
import { getFleetLiveConcurrencySnapshot, queryAccountRollingTrafficRange, queryFleetTrafficRange } from '../access/userTelemetry';
import { feedbackStore } from '../feedback/store';
import { honorStore, resolveHonorTzOffsetMinutes } from '../honors/store';
import { teamLiaisonStore } from '../liaison/store';
import { invocationStore } from '../marketplace/invocations';
import { marketplaceStore } from '../marketplace/store';
import {
    buildLeaderboardBoard,
    LEADERBOARD_PERIODS,
    presentLeaderboard,
    resolveLeaderboardWindow,
    resolveNextWeeklySettlementMs,
    type LeaderboardBoard,
    type LeaderboardDingtalkAuditEvent,
    type LeaderboardMember,
    type LeaderboardParallelEvent,
    type LeaderboardUsageEvent,
    type LeaderboardWindow,
} from './board';
import { resolveCheerWeekKey, summarizeCheers, toggleCheer } from './cheerStore';
import { KnowledgeSnapshotInputSchema, knowledgeSnapshotStore } from './knowledgeStore';
import {
    ExternalUsagePushInputSchema,
    SAFE_EXTERNAL_SOURCE_KEY_RE,
    externalUsageStore,
} from './externalUsageStore';

export interface LeaderboardRouteDeps {
    origin: string;
    verifyToken: (token: string) => Promise<{ userId: string; kind: string; extras?: unknown } | null>;
    loadAccountRole: (userId: string) => Promise<{ id: string; role: AccountRole; enabled: boolean } | null>;
    /** Every enabled team account, with the name, avatar and department to show on the board. */
    listMembers: () => Promise<LeaderboardMember[]>;
    /** One event per recorded request inside the window, for any account. */
    loadUsageEvents: (window: LeaderboardWindow) => Promise<LeaderboardUsageEvent[]>;
    loadParallelEvents?: (window: LeaderboardWindow, memberAccountIds: readonly string[]) => Promise<LeaderboardParallelEvent[]>;
    /** Explicit human-initiated DingTalk share & active DM audit events (excludes background Agent auto-pushes). */
    loadDingtalkAuditEvents?: (window: LeaderboardWindow) => Promise<LeaderboardDingtalkAuditEvent[]>;
    now?: () => number;
}

const DAY_MS = 86_400_000;
const HISTORY_LOOKBACK_DAYS = 90;
const LEADERBOARD_CACHE_TTL_MS = 30_000;
const LEADERBOARD_CACHE_MAX = 32;
const boardCache = new Map<string, { at: number; board: Promise<LeaderboardBoard> }>();

const CHEER_RATE_WINDOW_MS = 60_000;
const CHEER_RATE_LIMIT = 30;
const cheerRateBuckets = new Map<string, number[]>();

export function invalidateLeaderboardBoardCache(): void {
    boardCache.clear();
}

export function resetLeaderboardCacheForTests(): void {
    boardCache.clear();
}

export function resetCheerRateLimitForTests(): void {
    cheerRateBuckets.clear();
}

function assertCheerRateLimit(actorId: string, nowMs: number): void {
    const cutoff = nowMs - CHEER_RATE_WINDOW_MS;
    const recent = (cheerRateBuckets.get(actorId) ?? []).filter((ts) => ts > cutoff);
    if (recent.length >= CHEER_RATE_LIMIT) {
        cheerRateBuckets.set(actorId, recent);
        throw new AccessError(429, 'rate_limited', '操作过于频繁，请稍后再试');
    }
    recent.push(nowMs);
    cheerRateBuckets.set(actorId, recent);
}

const querySchema = z.object({
    period: z.enum(LEADERBOARD_PERIODS).default('week'),
    topDeptId: z.string().regex(/^[\w-]{1,64}$/).optional(),
    tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).default(0),
}).strict();

const cheerBodySchema = z.object({
    targetAccountId: z.string().trim().min(1).max(191),
    period: z.enum(LEADERBOARD_PERIODS).default('week'),
    tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).default(0),
}).strict();

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : '';
}

function shouldExcludeAdmins(allMembers: readonly LeaderboardMember[], excludeAdmins: boolean): boolean {
    return excludeAdmins && allMembers.some((m) => m.role && m.role !== 'admin');
}

function filterRankedMembers(allMembers: LeaderboardMember[], excludeAdmins: boolean): LeaderboardMember[] {
    return shouldExcludeAdmins(allMembers, excludeAdmins)
        ? allMembers.filter((m) => m.role !== 'admin')
        : allMembers;
}

export function registerLeaderboardRoutes(
    app: FastifyInstance,
    deps: LeaderboardRouteDeps,
): { warmHonors: () => Promise<void>; getWeeklyRanks: (tzOffsetMinutes?: number) => Promise<Map<string, number>> } {
    const now = deps.now ?? (() => Date.now());
    let loadBoardRef: ((period: (typeof LEADERBOARD_PERIODS)[number], tzOffsetMinutes: number) => Promise<LeaderboardBoard>) | null = null;
    let lastWarmAt = 0;
    let inflightWarm: Promise<void> | null = null;
    const HONOR_WARM_TTL_MS = 120_000;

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
                return reply.code(statusCode).send({ error: '输入无效', code: 'invalid_input' });
            }
            return reply.code(500).send({ error: '贡献榜暂时不可用，请稍后重试', code: 'leaderboard_error' });
        });

        const requireAuth = async (req: FastifyRequest, allowedKinds: readonly string[]) => {
            const verified = await deps.verifyToken(bearerToken(req));
            if (!verified) throw new AccessError(401, 'auth_required', '请先登录 Yulor');
            if (!allowedKinds.includes(verified.kind)) {
                throw new AccessError(403, 'web_required', '此操作仅允许通过 Yulor 网页端或管理员设备凭据执行');
            }
            const account = await deps.loadAccountRole(verified.userId);
            if (!account || !account.enabled) {
                throw new AccessError(401, 'account_unavailable', '账号已停用或登录已失效');
            }
            return { ...account, tokenKind: verified.kind, tokenExtras: verified.extras };
        };

        const loadBoard = (period: (typeof LEADERBOARD_PERIODS)[number], tzOffsetMinutes: number): Promise<LeaderboardBoard> => {
            const nowMs = now();
            const excludeAdmins = honorStore.getCommunityConfig().excludeAdminsFromLeaderboard;
            const key = `${period}|${tzOffsetMinutes}|${excludeAdmins ? 'noadmin' : 'all'}`;
            const cached = boardCache.get(key);
            if (cached && nowMs - cached.at < LEADERBOARD_CACHE_TTL_MS) return cached.board;
            const board = (async () => {
                const window = resolveLeaderboardWindow(period, nowMs, tzOffsetMinutes);
                const shiftMs = tzOffsetMinutes * 60_000;
                const todayStart = Math.floor((nowMs - shiftMs) / DAY_MS) * DAY_MS + shiftMs;
                const spanMs = period === 'week' ? 7 * DAY_MS : 30 * DAY_MS;
                const historyWindow: LeaderboardWindow = window.sinceMs === null
                    ? window
                    : {
                        sinceMs: Math.min(window.sinceMs - spanMs, todayStart - (HISTORY_LOOKBACK_DAYS - 1) * DAY_MS),
                        untilMs: window.untilMs,
                    };
                const roster = deps.listMembers();
                const [allMembers, localUsageEvents, dingtalkAuditEvents, parallelEvents] = await Promise.all([
                    roster,
                    deps.loadUsageEvents(historyWindow),
                    deps.loadDingtalkAuditEvents ? deps.loadDingtalkAuditEvents(historyWindow).catch(() => []) : Promise.resolve<LeaderboardDingtalkAuditEvent[]>([]),
                    roster.then(rows => deps.loadParallelEvents?.(historyWindow,
                        filterRankedMembers(rows, excludeAdmins).map(m => m.id)) ?? []).catch(() => []),
                ]);
                const members = filterRankedMembers(allMembers, excludeAdmins);
                const externalUsageEvents = externalUsageStore.listEvents(historyWindow);
                const usageEvents = externalUsageEvents.length > 0
                    ? [...localUsageEvents, ...externalUsageEvents]
                    : localUsageEvents;
                const previousInvocations = window.sinceMs !== null
                    ? invocationStore.summarize({ sinceMs: window.sinceMs - spanMs, untilMs: window.sinceMs })
                    : undefined;
                const currentWeekKey = resolveCheerWeekKey(nowMs, tzOffsetMinutes);
                const cheers = summarizeCheers({ window, currentWeekKey });
                let feedbackItems: ReturnType<typeof feedbackStore.list> = [];
                try {
                    feedbackItems = feedbackStore.list();
                } catch {
                    // Fail safe on read-only board view if feedback file is unreadable.
                }
                let liaisonItems: ReturnType<typeof teamLiaisonStore.listAllRequests> = [];
                try {
                    liaisonItems = teamLiaisonStore.listAllRequests();
                } catch {
                    // Fail safe on read-only board view if liaison store is unreadable.
                }
                const built = buildLeaderboardBoard({
                    period,
                    tzOffsetMinutes,
                    nowMs,
                    members,
                    usageEvents,
                    communityItems: marketplaceStore.listCommunityContributions(),
                    feedbackItems,
                    liaisonItems,
                    dingtalkAuditEvents,
                    parallelEvents,
                    invocations: invocationStore.summarize({
                        ...(window.sinceMs !== null ? { sinceMs: window.sinceMs } : {}),
                        untilMs: window.untilMs,
                    }),
                    previousInvocations,
                    cheers,
                    knowledge: knowledgeSnapshotStore.read(),
                });
                return built;
            })();
            if (boardCache.size >= LEADERBOARD_CACHE_MAX) boardCache.clear();
            boardCache.set(key, { at: nowMs, board });
            // A failed build must not be served again from the cache.
            board.catch(() => {
                if (boardCache.get(key)?.board === board) boardCache.delete(key);
            });
            return board;
        };
        loadBoardRef = loadBoard;

        /**
         * The whole team's contribution board. Open to every enabled account with full
         * rankings and four-dimension metrics visible to all team members.
         */
        scope.get('/v1/lmc/leaderboard', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            const cfg = honorStore.getCommunityConfig();
            if (!cfg.leaderboardEnabled) {
                throw new AccessError(403, 'feature_disabled', '管理员已关闭团队贡献榜');
            }
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可查看团队贡献榜');
            }
            const query = querySchema.parse(req.query ?? {});
            const [board, allMembers] = await Promise.all([
                loadBoard(query.period, query.tzOffsetMinutes),
                actor.role === 'admin' && cfg.excludeAdminsFromLeaderboard ? deps.listMembers() : Promise.resolve<LeaderboardMember[]>([]),
            ]);
            const presented = presentLeaderboard(
                board,
                { accountId: actor.id, canSeeAllInputs: true },
                query.topDeptId ?? null,
            );
            return {
                ...presented,
                viewerExcludedAsAdmin: actor.role === 'admin' && shouldExcludeAdmins(allMembers, cfg.excludeAdminsFromLeaderboard),
            };
        });

        /**
         * Toggles one peer cheer for a teammate in the current weekly settlement cycle.
         * Browser and device credentials only (never session tokens or group bots); no self-cheer.
         */
        scope.post('/v1/lmc/leaderboard/cheer', { bodyLimit: 16 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (!honorStore.getCommunityConfig().leaderboardEnabled) {
                throw new AccessError(403, 'feature_disabled', '管理员已关闭团队贡献榜');
            }
            const body = cheerBodySchema.parse(req.body ?? {});
            if (actor.id === body.targetAccountId) {
                throw new AccessError(400, 'self_cheer_forbidden', '不能给自己喝彩');
            }
            const nowMs = now();
            assertCheerRateLimit(actor.id, nowMs);
            const cfg = honorStore.getCommunityConfig();
            const allMembers = await deps.listMembers();
            const members = filterRankedMembers(allMembers, cfg.excludeAdminsFromLeaderboard);
            if (!members.some((m) => m.id === body.targetAccountId)) {
                throw new AccessError(404, 'member_not_found', '找不到该团队成员');
            }
            // Strictly synchronous read-modify-write after async member verification (zero lost-update race).
            const writeAt = now();
            const weekKey = resolveCheerWeekKey(writeAt, body.tzOffsetMinutes);
            const cheeredByMe = toggleCheer({
                fromAccountId: actor.id,
                targetAccountId: body.targetAccountId,
                weekKey,
                nowMs: writeAt,
            });
            const window = resolveLeaderboardWindow(body.period, writeAt, body.tzOffsetMinutes);
            const cheerCount = summarizeCheers({ window, currentWeekKey: weekKey }).get(body.targetAccountId)?.totalCount ?? 0;
            boardCache.clear();
            return {
                targetAccountId: body.targetAccountId,
                cheeredByMe,
                cheerCount,
            };
        });

        /** Replaces (or merges into) the per-member knowledge counts. Full administrators only. */
        scope.put('/v1/lmc/leaderboard/knowledge-snapshot', { bodyLimit: 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const input = KnowledgeSnapshotInputSchema.parse(req.body ?? {});
            const result = knowledgeSnapshotStore.put(actor.id, input, now());
            boardCache.clear();
            return { success: true, ...result };
        });

        const externalUsageAdmission = createInFlightAdmission(4);
        const externalUsageAdmissions = new WeakMap<
            object,
            { actor: Awaited<ReturnType<typeof requireAuth>>; release: () => void }
        >();

        /** Live concurrency & 1h/24h traffic snapshot for multi-instance federation. Full administrators only. */
        scope.get('/v1/lmc/leaderboard/live-telemetry', async (req, reply) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            reply.header('Cache-Control', 'no-store');
            const nowMs = now();
            const q = (req.query ?? {}) as Record<string, unknown>;
            const mineOnly = q.scope === 'mine';
            const conc = getFleetLiveConcurrencySnapshot(nowMs);
            const traffic1h = queryFleetTrafficRange(nowMs - 3_600_000, nowMs, nowMs);
            const traffic24h = queryFleetTrafficRange(nowMs - 86_400_000, nowMs, nowMs);
            if (mineOnly) {
                const mine = conc.byAccount[actor.id] ?? { running: 0, active: 0 };
                const my1h = queryAccountRollingTrafficRange(actor.id, nowMs - 3_600_000, nowMs, nowMs);
                const my24h = queryAccountRollingTrafficRange(actor.id, nowMs - 86_400_000, nowMs, nowMs);
                return {
                    capturedAt: nowMs,
                    runningConcurrency: mine.running,
                    activeSessions: mine.active,
                    traffic1hBytes: my1h.totalBytes,
                    traffic24hBytes: my24h.totalBytes,
                    byAccount: { [actor.id]: mine },
                };
            }
            return {
                capturedAt: nowMs,
                runningConcurrency: conc.runningConcurrency,
                activeSessions: conc.activeSessions,
                traffic1hBytes: traffic1h.totalBytes,
                traffic24hBytes: traffic24h.totalBytes,
                byAccount: conc.byAccount,
            };
        });

        /** Replaces (or merges into) pre-bucketed external usage for multi-instance federation. Full administrators only. */
        scope.put('/v1/lmc/leaderboard/external-usage', {
            bodyLimit: 32 * 1024 * 1024,
            onRequest: async (req, reply) => {
                // Authenticate admin role and cap concurrency BEFORE Fastify buffers or parses up to 32 MiB.
                const actor = await requireAuth(req, ['web', 'device']);
                if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
                const slot = externalUsageAdmission.acquire(req, reply);
                if (!slot.ok) {
                    throw slot.reason === 'closed'
                        ? new AccessError(400, 'client_closed', '连接已断开')
                        : new AccessError(503, 'external_usage_busy', '外部用量同步繁忙，请稍后重试');
                }
                externalUsageAdmissions.set(req, { actor, release: slot.release });
            },
        }, async (req) => {
            const admitted = externalUsageAdmissions.get(req);
            try {
                const actor = admitted?.actor ?? await requireAuth(req, ['web', 'device']);
                if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
                const input = ExternalUsagePushInputSchema.parse(req.body ?? {});
                const result = externalUsageStore.put(actor.id, input, now());
                boardCache.clear();
                return { success: true, ...result };
            } finally {
                admitted?.release();
            }
        });

        /** Removes a previously pushed external usage source. Full administrators only. */
        scope.delete<{ Params: { sourceKey: string } }>('/v1/lmc/leaderboard/external-usage/:sourceKey', async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const sourceKey = String(req.params?.sourceKey ?? '').trim();
            if (!SAFE_EXTERNAL_SOURCE_KEY_RE.test(sourceKey)) {
                throw new AccessError(400, 'invalid_source_key', '外部来源标识无效');
            }
            const result = externalUsageStore.deleteSource(sourceKey, now());
            boardCache.clear();
            return { success: true, ...result };
        });
    });

    const warmHonors = async (): Promise<void> => {
        if (!loadBoardRef) return;
        const nowMs = now();
        if (nowMs - lastWarmAt < HONOR_WARM_TTL_MS) return;
        if (inflightWarm) return inflightWarm;
        const runner = (async () => {
            // Permanent awards always evaluate at one authoritative server timezone so callers cannot game tz offsets.
            const canonicalTz = resolveHonorTzOffsetMinutes();
            const excludeAdmins = honorStore.getCommunityConfig().excludeAdminsFromLeaderboard;
            const allWindow = resolveLeaderboardWindow('all', nowMs, canonicalTz);
            const roster = deps.listMembers();
            const [allMembers, allLocalUsageEvents, parallelEvents] = await Promise.all([
                roster,
                deps.loadUsageEvents(allWindow),
                roster.then(rows => deps.loadParallelEvents?.(allWindow, rows.map(m => m.id)) ?? []).catch(() => []),
            ]);
            const excludeActive = shouldExcludeAdmins(allMembers, excludeAdmins);
            const members = excludeActive ? allMembers.filter((m) => m.role !== 'admin') : allMembers;
            const allExternalUsageEvents = externalUsageStore.listEvents(allWindow);
            const allUsageEvents = allExternalUsageEvents.length > 0
                ? [...allLocalUsageEvents, ...allExternalUsageEvents]
                : allLocalUsageEvents;
            const communityItems = marketplaceStore.listCommunityContributions();
            const knowledge = knowledgeSnapshotStore.read();
            let feedbackItems: ReturnType<typeof feedbackStore.list> = [];
            try {
                feedbackItems = feedbackStore.list();
            } catch {
                // Fail safe if feedback store is unreadable.
            }

            // Build ranked all-time board and (if needed) admin-only wallet board from the SAME single all-time fetch.
            const allInvocations = invocationStore.summarize({ untilMs: allWindow.untilMs });
            const allBoard = buildLeaderboardBoard({
                period: 'all',
                tzOffsetMinutes: canonicalTz,
                nowMs,
                members,
                usageEvents: allUsageEvents,
                parallelEvents,
                communityItems,
                feedbackItems,
                invocations: allInvocations,
                knowledge,
            });
            honorStore.syncFromLeaderboardBoard(allBoard, nowMs, { closedPeriod: false });

            // Keep excluded admins' personal all-time wallet & non-rank milestones synced without putting them on the ranked board.
            if (excludeActive) {
                const adminMembers = allMembers.filter((m) => m.role === 'admin');
                if (adminMembers.length > 0) {
                    const adminAllBoard = buildLeaderboardBoard({
                        period: 'all',
                        tzOffsetMinutes: canonicalTz,
                        nowMs,
                        members: adminMembers,
                        usageEvents: allUsageEvents,
                        parallelEvents,
                        communityItems,
                        feedbackItems,
                        invocations: allInvocations,
                        knowledge,
                    });
                    honorStore.syncFromLeaderboardBoard(adminAllBoard, nowMs, { closedPeriod: false });
                }
            }

            // Period-bound awards (weeklyChampion, fullAttendance) settle strictly from CLOSED periods
            // and exclude full admins when `excludeActive` so #1 belongs strictly to ranked members.
            const nextMonday = resolveNextWeeklySettlementMs(nowMs, canonicalTz);
            const thisMonday = nextMonday - 7 * DAY_MS;
            const prevMonday = thisMonday - 7 * DAY_MS;
            const closedWeekWindow: LeaderboardWindow = { sinceMs: prevMonday, untilMs: thisMonday };

            const shiftMs = canonicalTz * 60_000;
            const todayStart = Math.floor((nowMs - shiftMs) / DAY_MS) * DAY_MS + shiftMs;
            const closedMonthWindow: LeaderboardWindow = { sinceMs: todayStart - 30 * DAY_MS, untilMs: todayStart };

            const closedWeekBoard = buildLeaderboardBoard({
                period: 'week',
                tzOffsetMinutes: canonicalTz,
                nowMs: thisMonday - 1,
                windowOverride: closedWeekWindow,
                members,
                usageEvents: allUsageEvents,
                parallelEvents,
                communityItems,
                feedbackItems,
                invocations: invocationStore.summarize({ sinceMs: closedWeekWindow.sinceMs!, untilMs: closedWeekWindow.untilMs }),
                knowledge,
            });
            honorStore.syncFromLeaderboardBoard(closedWeekBoard, nowMs, { closedPeriod: true });

            const closedMonthBoard = buildLeaderboardBoard({
                period: 'month',
                tzOffsetMinutes: canonicalTz,
                nowMs: todayStart - 1,
                windowOverride: closedMonthWindow,
                members,
                usageEvents: allUsageEvents,
                parallelEvents,
                communityItems,
                feedbackItems,
                invocations: invocationStore.summarize({ sinceMs: closedMonthWindow.sinceMs!, untilMs: closedMonthWindow.untilMs }),
                knowledge,
            });
            honorStore.syncFromLeaderboardBoard(closedMonthBoard, nowMs, { closedPeriod: true });
            lastWarmAt = now();
        })().finally(() => {
            if (inflightWarm === runner) inflightWarm = null;
        });
        inflightWarm = runner;
        return runner;
    };

    const getWeeklyRanks = async (tzOffsetMinutes = resolveHonorTzOffsetMinutes()): Promise<Map<string, number>> => {
        if (!loadBoardRef) return new Map();
        try {
            const board = await loadBoardRef('week', tzOffsetMinutes);
            const map = new Map<string, number>();
            for (const entry of board.entries) {
                map.set(entry.accountId, entry.rank);
            }
            return map;
        } catch {
            return new Map();
        }
    };

    return { warmHonors, getWeeklyRanks };
}
