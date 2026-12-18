import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { AccessError, type AccountRole } from '../access/policy';
import { parseRuntimeScope } from '../access/runtimeScope';
import { invocationStore } from '../marketplace/invocations';
import { marketplaceStore } from '../marketplace/store';
import {
    buildLeaderboardBoard,
    LEADERBOARD_PERIODS,
    presentLeaderboard,
    resolveLeaderboardWindow,
    type LeaderboardBoard,
    type LeaderboardMember,
    type LeaderboardUsageEvent,
    type LeaderboardWindow,
} from './board';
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
    /** Every enabled team account, with the name and department to show on the board. */
    listMembers: () => Promise<LeaderboardMember[]>;
    /** One event per recorded request inside the window, for any account. */
    loadUsageEvents: (window: LeaderboardWindow) => Promise<LeaderboardUsageEvent[]>;
    now?: () => number;
}

const LEADERBOARD_CACHE_TTL_MS = 30_000;
const LEADERBOARD_CACHE_MAX = 32;
const boardCache = new Map<string, { at: number; board: Promise<LeaderboardBoard> }>();

export function resetLeaderboardCacheForTests(): void {
    boardCache.clear();
}

const querySchema = z.object({
    period: z.enum(LEADERBOARD_PERIODS).default('week'),
    topDeptId: z.string().regex(/^[\w-]{1,64}$/).optional(),
    tzOffsetMinutes: z.coerce.number().int().min(-840).max(840).default(0),
}).strict();

function bearerToken(req: FastifyRequest): string {
    const header = req.headers.authorization;
    return header?.startsWith('Bearer ') ? header.slice(7) : '';
}

export function registerLeaderboardRoutes(app: FastifyInstance, deps: LeaderboardRouteDeps): void {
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
            const key = `${period}|${tzOffsetMinutes}`;
            const cached = boardCache.get(key);
            if (cached && nowMs - cached.at < LEADERBOARD_CACHE_TTL_MS) return cached.board;
            const board = (async () => {
                const window = resolveLeaderboardWindow(period, nowMs, tzOffsetMinutes);
                const [members, localUsageEvents] = await Promise.all([deps.listMembers(), deps.loadUsageEvents(window)]);
                const externalUsageEvents = externalUsageStore.listEvents(window);
                const usageEvents = externalUsageEvents.length > 0
                    ? [...localUsageEvents, ...externalUsageEvents]
                    : localUsageEvents;
                return buildLeaderboardBoard({
                    period,
                    tzOffsetMinutes,
                    nowMs,
                    members,
                    usageEvents,
                    communityItems: marketplaceStore.listCommunityContributions(),
                    invocations: invocationStore.summarize({
                        ...(window.sinceMs !== null ? { sinceMs: window.sinceMs } : {}),
                        untilMs: window.untilMs,
                    }),
                    knowledge: knowledgeSnapshotStore.read(),
                });
            })();
            if (boardCache.size >= LEADERBOARD_CACHE_MAX) boardCache.clear();
            boardCache.set(key, { at: nowMs, board });
            // A failed build must not be served again from the cache.
            board.catch(() => {
                if (boardCache.get(key)?.board === board) boardCache.delete(key);
            });
            return board;
        };

        /**
         * The whole team's contribution board. Open to every enabled account with full
         * rankings and four-dimension metrics visible to all team members.
         */
        scope.get('/v1/lmc/leaderboard', async (req) => {
            const actor = await requireAuth(req, ['web', 'device', 'session']);
            if (actor.tokenKind === 'session' && parseRuntimeScope(actor.tokenExtras)?.botMode === 'group') {
                throw new AccessError(403, 'forbidden', '群聊机器人会话不可查看团队贡献榜');
            }
            const query = querySchema.parse(req.query ?? {});
            const board = await loadBoard(query.period, query.tzOffsetMinutes);
            return presentLeaderboard(
                board,
                { accountId: actor.id, canSeeAllInputs: true },
                query.topDeptId ?? null,
            );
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

        /** Replaces (or merges into) pre-bucketed external usage for multi-instance federation. Full administrators only. */
        scope.put('/v1/lmc/leaderboard/external-usage', { bodyLimit: 10 * 1024 * 1024 }, async (req) => {
            const actor = await requireAuth(req, ['web', 'device']);
            if (actor.role !== 'admin') throw new AccessError(403, 'admin_required', '需要管理员权限');
            const input = ExternalUsagePushInputSchema.parse(req.body ?? {});
            const result = externalUsageStore.put(actor.id, input, now());
            boardCache.clear();
            return { success: true, ...result };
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
}
