import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
    PlatformNoticeNoteSchema,
    PlatformNoticeSchema,
    type PlatformNotice,
    type PlatformNoticePublicResponse,
} from 'lmc-wire';
import { db } from '@/storage/db';
import { eventRouter } from '@/app/events/eventRouter';
import { AccessError } from '@/lmc/access/policy';
import { onBeforeShutdown } from '@/utils/shutdown';
import { log } from '@/utils/log';

const COMPLETED_NOTICE_TTL_MS = 5 * 60_000;
const DEFAULT_SCHEDULED_LEAD_MS = 2 * 60_000;
const MAX_RESTART_SAMPLES = 10;
const MIN_RESTART_SAMPLES_FOR_ESTIMATE = 3;
const MIN_VALID_RESTART_MS = 1_000;
const MAX_VALID_RESTART_MS = 30 * 60_000;
const PRE_SHUTDOWN_FLUSH_DELAY_MS = 280;

interface PersistedPlatformNoticeState {
    notice: PlatformNotice | null;
    restartDurationsMs: number[];
}

export interface PlatformNoticeDeps {
    statePath?: string;
    now?: () => number;
    broadcast?: (payload: { type: 'platform-notice'; notice: PlatformNotice | null; serverNow: number }) => void;
    flushDelayMs?: number;
}

const persistedStateSchema = z.object({
    notice: PlatformNoticeSchema.nullable().catch(null),
    restartDurationsMs: z.array(z.number().int().nonnegative()).catch([]),
});

const putNoticeBodySchema = z.object({
    kind: z.enum(['update', 'maintenance']),
    scope: z.enum(['server', 'server-and-agents']).optional(),
    phase: z.enum(['scheduled', 'restarting']),
    startsAt: z.number().finite().optional(),
    expectedMs: z.number().int().positive().max(24 * 60 * 60 * 1000).nullable().optional(),
    note: PlatformNoticeNoteSchema.optional(),
}).strict();

function defaultStorePath(): string {
    if (process.env.LMC_PLATFORM_NOTICE_STATE_PATH?.trim()) {
        return process.env.LMC_PLATFORM_NOTICE_STATE_PATH.trim();
    }
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'platform-notice.json');
}

function loadState(statePath?: string): PersistedPlatformNoticeState {
    const file = statePath || defaultStorePath();
    if (!existsSync(file)) {
        return { notice: null, restartDurationsMs: [] };
    }
    try {
        const raw = JSON.parse(readFileSync(file, 'utf8'));
        const parsed = persistedStateSchema.safeParse(raw);
        if (!parsed.success) {
            return { notice: null, restartDurationsMs: [] };
        }
        return {
            notice: parsed.data.notice,
            restartDurationsMs: parsed.data.restartDurationsMs.slice(-MAX_RESTART_SAMPLES),
        };
    } catch {
        return { notice: null, restartDurationsMs: [] };
    }
}

function saveState(state: PersistedPlatformNoticeState, statePath?: string): void {
    const file = statePath || defaultStorePath();
    mkdirSync(dirname(file), { recursive: true });
    const tmp = `${file}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
    writeFileSync(tmp, JSON.stringify({
        notice: state.notice,
        restartDurationsMs: state.restartDurationsMs.slice(-MAX_RESTART_SAMPLES),
    }, null, 2), 'utf8');
    renameSync(tmp, file);
}

export function computeRecommendedExpectedMs(samples: readonly number[]): number | null {
    const valid = samples
        .filter((n) => Number.isFinite(n) && n >= MIN_VALID_RESTART_MS && n <= MAX_VALID_RESTART_MS)
        .sort((a, b) => a - b);
    if (valid.length < MIN_RESTART_SAMPLES_FOR_ESTIMATE) return null;
    const p80Index = Math.min(valid.length - 1, Math.ceil(valid.length * 0.8) - 1);
    return Math.ceil(valid[p80Index] / 1_000) * 1_000;
}

function resolvePublicNotice(notice: PlatformNotice | null, now: number): PlatformNotice | null {
    if (!notice) return null;
    if (notice.phase === 'cancelled') return null;
    if (notice.phase === 'completed') {
        const finishedAt = notice.completedAt ?? notice.updatedAt;
        if (now - finishedAt > COMPLETED_NOTICE_TTL_MS) {
            return null;
        }
    }
    return notice;
}

function defaultBroadcast(payload: { type: 'platform-notice'; notice: PlatformNotice | null; serverNow: number }): void {
    eventRouter.broadcastUserScopedEphemeral(payload);
}

export function getPublicPlatformNotice(deps: PlatformNoticeDeps = {}): PlatformNoticePublicResponse {
    const now = (deps.now ?? Date.now)();
    const state = loadState(deps.statePath);
    return {
        notice: resolvePublicNotice(state.notice, now),
        serverNow: now,
        recommendedExpectedMs: computeRecommendedExpectedMs(state.restartDurationsMs),
    };
}

export function setPlatformNotice(
    input: z.infer<typeof putNoticeBodySchema>,
    deps: PlatformNoticeDeps = {},
): PlatformNoticePublicResponse {
    const now = (deps.now ?? Date.now)();
    const state = loadState(deps.statePath);
    const recommendedExpectedMs = computeRecommendedExpectedMs(state.restartDurationsMs);
    const prev = state.notice;
    const sameActive = prev && (prev.phase === 'scheduled' || prev.phase === 'restarting');
    const cleanNote = input.note && (input.note.zh || input.note.en)
        ? {
            ...(input.note.zh ? { zh: input.note.zh } : {}),
            ...(input.note.en ? { en: input.note.en } : {}),
        }
        : undefined;

    const notice: PlatformNotice = {
        id: sameActive ? prev.id : `notice-${randomUUID().slice(0, 8)}`,
        revision: sameActive ? prev.revision + 1 : 1,
        kind: input.kind,
        scope: input.scope ?? 'server',
        phase: input.phase,
        startsAt: input.startsAt ?? (input.phase === 'scheduled' ? now + DEFAULT_SCHEDULED_LEAD_MS : now),
        expectedMs: input.expectedMs === undefined ? recommendedExpectedMs : input.expectedMs,
        ...(cleanNote ? { note: cleanNote } : {}),
        updatedAt: now,
        completedAt: null,
        actualMs: null,
    };

    const nextState: PersistedPlatformNoticeState = {
        notice,
        restartDurationsMs: state.restartDurationsMs,
    };
    saveState(nextState, deps.statePath);
    (deps.broadcast ?? defaultBroadcast)({
        type: 'platform-notice',
        notice,
        serverNow: now,
    });
    return {
        notice,
        serverNow: now,
        recommendedExpectedMs,
    };
}

export function clearPlatformNotice(deps: PlatformNoticeDeps = {}): PlatformNoticePublicResponse {
    const now = (deps.now ?? Date.now)();
    const state = loadState(deps.statePath);
    const nextState: PersistedPlatformNoticeState = {
        notice: null,
        restartDurationsMs: state.restartDurationsMs,
    };
    saveState(nextState, deps.statePath);
    (deps.broadcast ?? defaultBroadcast)({
        type: 'platform-notice',
        notice: null,
        serverNow: now,
    });
    return {
        notice: null,
        serverNow: now,
        recommendedExpectedMs: computeRecommendedExpectedMs(state.restartDurationsMs),
    };
}

export async function markPlatformNoticeRestartingBeforeShutdown(
    deps: PlatformNoticeDeps = {},
): Promise<PlatformNotice> {
    const now = (deps.now ?? Date.now)();
    const state = loadState(deps.statePath);
    const recommendedExpectedMs = computeRecommendedExpectedMs(state.restartDurationsMs);
    const prev = state.notice;
    const notice: PlatformNotice = prev && (prev.phase === 'scheduled' || prev.phase === 'restarting')
        ? {
            ...prev,
            revision: prev.revision + 1,
            phase: 'restarting',
            startsAt: prev.phase === 'restarting' ? prev.startsAt : now,
            expectedMs: prev.expectedMs ?? recommendedExpectedMs,
            updatedAt: now,
            completedAt: null,
            actualMs: null,
        }
        : {
            id: `auto-${randomUUID().slice(0, 8)}`,
            revision: 1,
            kind: 'update',
            scope: 'server',
            phase: 'restarting',
            startsAt: now,
            expectedMs: recommendedExpectedMs,
            updatedAt: now,
            completedAt: null,
            actualMs: null,
        };

    saveState({
        notice,
        restartDurationsMs: state.restartDurationsMs,
    }, deps.statePath);

    (deps.broadcast ?? defaultBroadcast)({
        type: 'platform-notice',
        notice,
        serverNow: now,
    });

    const flushMs = deps.flushDelayMs ?? PRE_SHUTDOWN_FLUSH_DELAY_MS;
    if (flushMs > 0) {
        await new Promise<void>((resolve) => setTimeout(resolve, flushMs));
    }
    return notice;
}

export function completeRestartingPlatformNoticeOnStartup(
    deps: PlatformNoticeDeps = {},
): PlatformNotice | null {
    const now = (deps.now ?? Date.now)();
    const state = loadState(deps.statePath);
    const prev = state.notice;
    if (!prev || prev.phase !== 'restarting') {
        return resolvePublicNotice(prev, now);
    }

    const startedAt = prev.updatedAt || prev.startsAt;
    const actualMs = Math.max(0, Math.round(now - startedAt));
    const nextSamples = actualMs >= MIN_VALID_RESTART_MS && actualMs <= MAX_VALID_RESTART_MS
        ? [...state.restartDurationsMs, actualMs].slice(-MAX_RESTART_SAMPLES)
        : state.restartDurationsMs;

    const completed: PlatformNotice = {
        ...prev,
        revision: prev.revision + 1,
        phase: 'completed',
        updatedAt: now,
        completedAt: now,
        actualMs,
    };

    saveState({
        notice: completed,
        restartDurationsMs: nextSamples,
    }, deps.statePath);

    (deps.broadcast ?? defaultBroadcast)({
        type: 'platform-notice',
        notice: completed,
        serverNow: now,
    });

    log({ module: 'platform-notice' }, `Marked platform restart completed in ${actualMs}ms (${nextSamples.length} duration samples)`);
    return completed;
}

export function registerPlatformNoticeShutdownHook(deps: PlatformNoticeDeps = {}): () => void {
    return onBeforeShutdown('platform-notice', async () => {
        await markPlatformNoticeRestartingBeforeShutdown(deps);
    });
}

async function requireFullAdmin(request: { userId: string; runtimeScope?: unknown }) {
    if (request.runtimeScope) {
        throw new AccessError(403, 'runtime_scope_forbidden', '会话级令牌无权修改平台更新公告');
    }
    const actor = await db.account.findUnique({
        where: { id: request.userId },
        select: { id: true, role: true, enabled: true },
    });
    if (!actor?.enabled || actor.role !== 'admin') {
        throw new AccessError(403, 'admin_required', '仅主管理员可发布或取消平台更新公告');
    }
    return actor;
}

export function registerPlatformNoticeRoutes(
    app: FastifyInstance,
    deps: PlatformNoticeDeps = {},
): void {
    app.get('/v1/lmc/platform-notice', async (_request, reply) => {
        reply.header('Cache-Control', 'no-store');
        return reply.send(getPublicPlatformNotice(deps));
    });

    app.put('/v1/lmc/admin/maintenance/notice', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const actor = await requireFullAdmin(request as any);
            const body = putNoticeBodySchema.parse(request.body ?? {});
            const result = setPlatformNotice(body, deps);
            if (!deps.statePath) {
                await db.lmcAccessAudit.create({
                    data: {
                        actorId: actor.id,
                        kind: 'maintenance',
                        targetId: 'platform-notice',
                        action: 'admin.maintenance.platform_notice_set',
                        after: {
                            id: result.notice?.id,
                            kind: result.notice?.kind,
                            scope: result.notice?.scope,
                            phase: result.notice?.phase,
                            startsAt: result.notice?.startsAt,
                            expectedMs: result.notice?.expectedMs,
                        },
                    },
                }).catch(() => {});
            }
            return reply.send(result);
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '平台更新公告参数格式无效', code: 'invalid_input' });
            }
            log({ module: 'platform-notice', level: 'error' }, `Failed to update platform notice: ${error}`);
            return reply.code(500).send({ error: '保存平台更新公告失败' });
        }
    });

    app.delete('/v1/lmc/admin/maintenance/notice', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const actor = await requireFullAdmin(request as any);
            const result = clearPlatformNotice(deps);
            if (!deps.statePath) {
                await db.lmcAccessAudit.create({
                    data: {
                        actorId: actor.id,
                        kind: 'maintenance',
                        targetId: 'platform-notice',
                        action: 'admin.maintenance.platform_notice_clear',
                    },
                }).catch(() => {});
            }
            return reply.send(result);
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            log({ module: 'platform-notice', level: 'error' }, `Failed to clear platform notice: ${error}`);
            return reply.code(500).send({ error: '取消平台更新公告失败' });
        }
    });
}
