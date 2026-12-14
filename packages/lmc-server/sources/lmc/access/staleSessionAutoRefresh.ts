import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { db } from '@/storage/db';
import { dispatchSessionEventPush } from '@/app/push/pushDispatch';
import { log } from '@/utils/log';
import { AccessError } from './policy';
import { adminRefreshSingleSession, loadAdminMachineSessionsSnapshot } from './adminOpsRoutes';

export type StaleRefreshScope = 'all' | 'owner' | 'shared';

export interface StaleRefreshScheduleConfig {
    enabled: boolean;
    timezone: string;
    windowStartHour: number;
    windowStartMinute: number;
    windowDurationMinutes: number;
    scope: StaleRefreshScope;
    notifyAdmin: boolean;
    updatedAt: number | null;
    updatedBy: string | null;
}

export interface StaleRefreshMachineSummary {
    machineId: string;
    machineName: string | null;
    machineVersion: string | null;
    totalActive: number;
    staleFound: number;
    refreshed: number;
    skippedBusy: number;
    skippedCurrent: number;
    failed: number;
}

export interface StaleRefreshRunSummary {
    trigger: 'scheduled' | 'manual';
    triggeredBy: string | null;
    localDate: string;
    startedAt: number;
    finishedAt: number;
    machinesChecked: number;
    totalStale: number;
    refreshed: number;
    skippedBusy: number;
    skippedCurrent: number;
    failed: number;
    machines: StaleRefreshMachineSummary[];
}

interface StoredStaleRefreshState {
    version: 1;
    config: StaleRefreshScheduleConfig;
    lastRunDate: string | null;
    lastRunAt: number | null;
    lastRunSummary: StaleRefreshRunSummary | null;
}

export interface StaleRefreshStatusView {
    config: StaleRefreshScheduleConfig;
    lastRunDate: string | null;
    lastRunAt: number | null;
    lastRunSummary: StaleRefreshRunSummary | null;
    running: boolean;
    windowLabel: string;
}

export interface LocalClockParts {
    localDate: string;
    hour: number;
    minute: number;
    minuteOfDay: number;
}

const DEFAULT_CONFIG: StaleRefreshScheduleConfig = {
    enabled: true,
    timezone: 'Asia/Shanghai',
    windowStartHour: 1,
    windowStartMinute: 15,
    windowDurationMinutes: 5,
    scope: 'all',
    notifyAdmin: true,
    updatedAt: null,
    updatedBy: null,
};

function defaultStorePath(): string {
    if (process.env.LMC_STALE_REFRESH_STATE_PATH?.trim()) {
        return process.env.LMC_STALE_REFRESH_STATE_PATH.trim();
    }
    const dataDir = process.env.DATA_DIR || './data';
    return join(dataDir, 'lmc-stale-refresh-schedule.json');
}

export function isValidIanaTimezone(tz: string): boolean {
    if (typeof tz !== 'string' || !tz.trim() || tz.length > 64) return false;
    try {
        new Intl.DateTimeFormat('en-US', { timeZone: tz.trim() }).format(new Date());
        return true;
    } catch {
        return false;
    }
}

export function formatWindowLabel(config: Pick<StaleRefreshScheduleConfig, 'windowStartHour' | 'windowStartMinute' | 'windowDurationMinutes' | 'timezone'>): string {
    const pad = (n: number) => String(n).padStart(2, '0');
    const startTotal = config.windowStartHour * 60 + config.windowStartMinute;
    const endTotal = (startTotal + config.windowDurationMinutes) % 1440;
    const endH = Math.floor(endTotal / 60);
    const endM = endTotal % 60;
    return `${pad(config.windowStartHour)}:${pad(config.windowStartMinute)}–${pad(endH)}:${pad(endM)} (${config.timezone})`;
}

export function getLocalClockParts(nowMs: number, timeZone: string): LocalClockParts {
    const safeTz = isValidIanaTimezone(timeZone) ? timeZone : DEFAULT_CONFIG.timezone;
    const fmt = new Intl.DateTimeFormat('en-CA', {
        timeZone: safeTz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
    });
    const parts = fmt.formatToParts(new Date(nowMs));
    const pick = (type: string): string => parts.find((p) => p.type === type)?.value ?? '00';
    const year = pick('year');
    const month = pick('month');
    const day = pick('day');
    const rawHour = Number(pick('hour'));
    const hour = rawHour === 24 ? 0 : rawHour;
    const minute = Number(pick('minute'));
    return {
        localDate: `${year}-${month}-${day}`,
        hour,
        minute,
        minuteOfDay: hour * 60 + minute,
    };
}

/**
 * Checks whether `nowMs` falls inside the configured daily window `[start, start + duration]`
 * in `config.timezone`, returning the logical window date (`YYYY-MM-DD`) so windows that wrap
 * across midnight (e.g. 23:58–00:03) still deduplicate cleanly to a single daily execution.
 */
export function evaluateStaleRefreshWindow(
    nowMs: number,
    config: Pick<StaleRefreshScheduleConfig, 'timezone' | 'windowStartHour' | 'windowStartMinute' | 'windowDurationMinutes'>,
): { inWindow: boolean; windowDate: string; clock: LocalClockParts } {
    const clock = getLocalClockParts(nowMs, config.timezone);
    const startMin = config.windowStartHour * 60 + config.windowStartMinute;
    const elapsed = (clock.minuteOfDay - startMin + 1440) % 1440;
    const inWindow = elapsed >= 0 && elapsed <= config.windowDurationMinutes;
    if (!inWindow) {
        return { inWindow: false, windowDate: clock.localDate, clock };
    }
    // If the window wrapped past midnight (current minute < start minute), anchor the logical run date
    // to the start of the window so the run counts for that night's calendar day.
    if (clock.minuteOfDay < startMin) {
        const anchorClock = getLocalClockParts(nowMs - elapsed * 60_000, config.timezone);
        return { inWindow: true, windowDate: anchorClock.localDate, clock };
    }
    return { inWindow: true, windowDate: clock.localDate, clock };
}

function normalizeConfig(raw: unknown): StaleRefreshScheduleConfig {
    const obj = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const tz = typeof obj.timezone === 'string' && isValidIanaTimezone(obj.timezone)
        ? obj.timezone.trim()
        : DEFAULT_CONFIG.timezone;
    const hour = typeof obj.windowStartHour === 'number' && Number.isInteger(obj.windowStartHour) && obj.windowStartHour >= 0 && obj.windowStartHour <= 23
        ? obj.windowStartHour
        : DEFAULT_CONFIG.windowStartHour;
    const minute = typeof obj.windowStartMinute === 'number' && Number.isInteger(obj.windowStartMinute) && obj.windowStartMinute >= 0 && obj.windowStartMinute <= 59
        ? obj.windowStartMinute
        : DEFAULT_CONFIG.windowStartMinute;
    const duration = typeof obj.windowDurationMinutes === 'number' && Number.isInteger(obj.windowDurationMinutes) && obj.windowDurationMinutes >= 1 && obj.windowDurationMinutes <= 60
        ? obj.windowDurationMinutes
        : DEFAULT_CONFIG.windowDurationMinutes;
    const scope: StaleRefreshScope = obj.scope === 'owner' || obj.scope === 'shared' ? obj.scope : 'all';
    return {
        enabled: typeof obj.enabled === 'boolean' ? obj.enabled : DEFAULT_CONFIG.enabled,
        timezone: tz,
        windowStartHour: hour,
        windowStartMinute: minute,
        windowDurationMinutes: duration,
        scope,
        notifyAdmin: typeof obj.notifyAdmin === 'boolean' ? obj.notifyAdmin : DEFAULT_CONFIG.notifyAdmin,
        updatedAt: typeof obj.updatedAt === 'number' && Number.isFinite(obj.updatedAt) ? obj.updatedAt : null,
        updatedBy: typeof obj.updatedBy === 'string' && obj.updatedBy.trim() ? obj.updatedBy.trim() : null,
    };
}

function loadState(filePath = defaultStorePath()): StoredStaleRefreshState {
    try {
        if (!existsSync(filePath)) {
            return {
                version: 1,
                config: { ...DEFAULT_CONFIG },
                lastRunDate: null,
                lastRunAt: null,
                lastRunSummary: null,
            };
        }
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<StoredStaleRefreshState>;
        return {
            version: 1,
            config: normalizeConfig(parsed.config),
            lastRunDate: typeof parsed.lastRunDate === 'string' ? parsed.lastRunDate : null,
            lastRunAt: typeof parsed.lastRunAt === 'number' && Number.isFinite(parsed.lastRunAt) ? parsed.lastRunAt : null,
            lastRunSummary: parsed.lastRunSummary && typeof parsed.lastRunSummary === 'object' ? parsed.lastRunSummary : null,
        };
    } catch {
        return {
            version: 1,
            config: { ...DEFAULT_CONFIG },
            lastRunDate: null,
            lastRunAt: null,
            lastRunSummary: null,
        };
    }
}

function saveState(state: StoredStaleRefreshState, filePath = defaultStorePath()): void {
    mkdirSync(dirname(filePath), { recursive: true, mode: 0o700 });
    const tmp = `${filePath}.${randomUUID()}.tmp`;
    try {
        writeFileSync(tmp, JSON.stringify(state, null, 2), { mode: 0o600, flag: 'wx' });
        renameSync(tmp, filePath);
    } finally {
        if (existsSync(tmp)) {
            try { unlinkSync(tmp); } catch {}
        }
    }
}

let activeRunPromise: Promise<StaleRefreshRunSummary> | null = null;

export function getStaleRefreshStatus(filePath = defaultStorePath()): StaleRefreshStatusView {
    const state = loadState(filePath);
    return {
        config: state.config,
        lastRunDate: state.lastRunDate,
        lastRunAt: state.lastRunAt,
        lastRunSummary: state.lastRunSummary,
        running: activeRunPromise !== null,
        windowLabel: formatWindowLabel(state.config),
    };
}

export function updateStaleRefreshConfig(
    patch: Partial<Pick<StaleRefreshScheduleConfig, 'enabled' | 'timezone' | 'windowStartHour' | 'windowStartMinute' | 'windowDurationMinutes' | 'scope' | 'notifyAdmin'>>,
    actorId: string,
    filePath = defaultStorePath(),
): StaleRefreshStatusView {
    const state = loadState(filePath);
    if (patch.timezone !== undefined && !isValidIanaTimezone(patch.timezone)) {
        throw new AccessError(400, 'invalid_timezone', '时区格式无效（需使用标准 IANA 时区如 Asia/Shanghai）');
    }
    const nextConfig: StaleRefreshScheduleConfig = {
        ...state.config,
        ...(patch.enabled !== undefined ? { enabled: patch.enabled } : {}),
        ...(patch.timezone !== undefined ? { timezone: patch.timezone.trim() } : {}),
        ...(patch.windowStartHour !== undefined ? { windowStartHour: patch.windowStartHour } : {}),
        ...(patch.windowStartMinute !== undefined ? { windowStartMinute: patch.windowStartMinute } : {}),
        ...(patch.windowDurationMinutes !== undefined ? { windowDurationMinutes: patch.windowDurationMinutes } : {}),
        ...(patch.scope !== undefined ? { scope: patch.scope } : {}),
        ...(patch.notifyAdmin !== undefined ? { notifyAdmin: patch.notifyAdmin } : {}),
        updatedAt: Date.now(),
        updatedBy: actorId,
    };
    const nextState: StoredStaleRefreshState = {
        ...state,
        config: nextConfig,
    };
    saveState(nextState, filePath);
    return getStaleRefreshStatus(filePath);
}

export interface StaleRefreshExecutionDeps {
    listOnlineMachineIds?: () => Promise<string[]>;
    loadMachineSnapshot?: typeof loadAdminMachineSessionsSnapshot;
    refreshSession?: typeof adminRefreshSingleSession;
    findPrimaryAdminId?: () => Promise<string | null>;
    listAdminNotifyIds?: () => Promise<string[]>;
    notifyAdminPush?: typeof dispatchSessionEventPush;
    staggerMs?: number;
    now?: () => number;
    statePath?: string;
}

/**
 * Executes a zero-token stale-session version alignment sweep across all online machines.
 * Strictly enforces:
 * - onlyStale = true (never restarts up-to-date sessions)
 * - includeBusy = false (never interrupts running/thinking turns)
 * - never wakes archived/inactive sessions
 * - bounded concurrency (<= 2 per machine) with gentle stagger
 */
export async function executeStaleSessionAutoRefresh(
    opts: {
        trigger: 'scheduled' | 'manual';
        triggeredBy?: string | null;
        windowDate?: string;
        deps?: StaleRefreshExecutionDeps;
    },
): Promise<StaleRefreshRunSummary> {
    if (activeRunPromise) {
        return activeRunPromise;
    }

    const run = (async (): Promise<StaleRefreshRunSummary> => {
        const deps = opts.deps ?? {};
        const nowFn = deps.now ?? Date.now;
        const filePath = deps.statePath ?? defaultStorePath();
        const staggerMs = deps.staggerMs ?? 400;
        const startedAt = nowFn();
        const state = loadState(filePath);
        const config = state.config;
        const clock = getLocalClockParts(startedAt, config.timezone);
        const localDate = opts.windowDate ?? clock.localDate;

        // For scheduled runs, mark lastRunDate upfront so a restart mid-sweep cannot double-fire tonight.
        if (opts.trigger === 'scheduled') {
            saveState({ ...state, lastRunDate: localDate, lastRunAt: startedAt }, filePath);
        }

        let actorId = opts.triggeredBy ?? null;
        if (!actorId) {
            if (deps.findPrimaryAdminId) {
                actorId = await deps.findPrimaryAdminId();
            } else {
                const primaryAdmin = await db.account.findFirst({
                    where: { role: 'admin', enabled: true },
                    orderBy: { createdAt: 'asc' },
                    select: { id: true },
                });
                actorId = primaryAdmin?.id ?? null;
            }
        }

        const machineIds = deps.listOnlineMachineIds
            ? await deps.listOnlineMachineIds()
            : (await db.machine.findMany({
                where: { active: true },
                select: { id: true },
                take: 100,
            })).map((m) => m.id);

        const loadSnapshot = deps.loadMachineSnapshot ?? loadAdminMachineSessionsSnapshot;
        const refreshOne = deps.refreshSession ?? adminRefreshSingleSession;

        const machines: StaleRefreshMachineSummary[] = [];
        let totalStale = 0;
        let totalRefreshed = 0;
        let totalSkippedBusy = 0;
        let totalSkippedCurrent = 0;
        let totalFailed = 0;

        for (const machineId of machineIds) {
            let snapshot;
            try {
                snapshot = await loadSnapshot(machineId, actorId ?? 'system', 'admin');
            } catch (err) {
                log({ module: 'maintenance', level: 'warn' }, `Stale refresh skipped machine ${machineId}: ${err}`);
                continue;
            }

            if (!snapshot.online || !snapshot.machineVersion) {
                continue;
            }

            const eligible: typeof snapshot.sessions = [];
            let mStale = 0;
            let mRefreshed = 0;
            let mSkippedBusy = 0;
            let mSkippedCurrent = 0;
            let mFailed = 0;

            for (const s of snapshot.sessions) {
                if (config.scope === 'owner' && !s.isOwnerSession) continue;
                if (config.scope === 'shared' && s.isOwnerSession) continue;
                if (!s.stale) {
                    mSkippedCurrent += 1;
                    continue;
                }
                mStale += 1;
                if (s.busy || s.refreshPending || s.unstartedNative) {
                    mSkippedBusy += 1;
                    continue;
                }
                eligible.push(s);
            }

            // Bounded concurrency = 2 with stagger to avoid host CPU/RAM spikes.
            let cursor = 0;
            const workers = Array.from({ length: Math.min(2, eligible.length) }, async (_, workerIdx) => {
                if (workerIdx > 0 && staggerMs > 0) {
                    await new Promise((r) => setTimeout(r, staggerMs));
                }
                while (cursor < eligible.length) {
                    const item = eligible[cursor++];
                    try {
                        const out = await refreshOne(actorId ?? 'system', item.sessionId, {
                            forceIfBusy: false,
                            actorRole: 'admin',
                        });
                        if (out.status === 'refreshed') mRefreshed += 1;
                        else if (out.status === 'skipped_busy') mSkippedBusy += 1;
                        else mFailed += 1;
                    } catch {
                        mFailed += 1;
                    }
                    if (cursor < eligible.length && staggerMs > 0) {
                        await new Promise((r) => setTimeout(r, staggerMs));
                    }
                }
            });
            await Promise.all(workers);

            totalStale += mStale;
            totalRefreshed += mRefreshed;
            totalSkippedBusy += mSkippedBusy;
            totalSkippedCurrent += mSkippedCurrent;
            totalFailed += mFailed;

            machines.push({
                machineId: snapshot.machineId,
                machineName: snapshot.machineName,
                machineVersion: snapshot.machineVersion,
                totalActive: snapshot.totalActive,
                staleFound: mStale,
                refreshed: mRefreshed,
                skippedBusy: mSkippedBusy,
                skippedCurrent: mSkippedCurrent,
                failed: mFailed,
            });
        }

        const finishedAt = nowFn();
        const summary: StaleRefreshRunSummary = {
            trigger: opts.trigger,
            triggeredBy: actorId,
            localDate,
            startedAt,
            finishedAt,
            machinesChecked: machines.length,
            totalStale,
            refreshed: totalRefreshed,
            skippedBusy: totalSkippedBusy,
            skippedCurrent: totalSkippedCurrent,
            failed: totalFailed,
            machines,
        };

        const latest = loadState(filePath);
        saveState({
            ...latest,
            lastRunDate: opts.trigger === 'scheduled' ? localDate : latest.lastRunDate,
            lastRunAt: finishedAt,
            lastRunSummary: summary,
        }, filePath);

        if (actorId && !deps.listOnlineMachineIds) {
            await db.lmcAccessAudit.create({
                data: {
                    actorId,
                    kind: 'maintenance',
                    targetId: 'stale-session-auto-refresh',
                    action: 'admin.maintenance.stale_refresh',
                    after: {
                        trigger: summary.trigger,
                        localDate: summary.localDate,
                        machinesChecked: summary.machinesChecked,
                        totalStale: summary.totalStale,
                        refreshed: summary.refreshed,
                        skippedBusy: summary.skippedBusy,
                        skippedCurrent: summary.skippedCurrent,
                        failed: summary.failed,
                    },
                },
            }).catch(() => {});
        }

        log(
            { module: 'maintenance' },
            `Stale-session auto-refresh (${summary.trigger}) finished: machines=${summary.machinesChecked} stale=${summary.totalStale} refreshed=${summary.refreshed} skippedBusy=${summary.skippedBusy} failed=${summary.failed}`,
        );

        // Optional summary push notification to full admins when scheduled sweep actually took action or hit failures.
        if (config.notifyAdmin && opts.trigger === 'scheduled' && (summary.refreshed > 0 || summary.failed > 0)) {
            try {
                const adminIds = deps.listAdminNotifyIds
                    ? await deps.listAdminNotifyIds()
                    : (await db.account.findMany({
                        where: { role: 'admin', enabled: true },
                        select: { id: true },
                        take: 10,
                    })).map((a) => a.id);
                const pushFn = deps.notifyAdminPush ?? dispatchSessionEventPush;
                const body = `定时对齐完成：刷新 ${summary.refreshed} 个旧版闲置会话，跳过运行中 ${summary.skippedBusy} 个${summary.failed > 0 ? `，失败 ${summary.failed} 个` : ''}。`;
                for (const uid of adminIds) {
                    await pushFn({
                        userId: uid,
                        sessionId: 'maintenance:stale-refresh',
                        title: 'Yulor 夜间旧会话版本对齐完成',
                        body,
                        data: { type: 'stale_refresh_summary', localDate: summary.localDate },
                    }).catch(() => {});
                }
            } catch {
                // Best-effort push only.
            }
        }

        return summary;
    })();

    activeRunPromise = run;
    try {
        return await run;
    } finally {
        if (activeRunPromise === run) {
            activeRunPromise = null;
        }
    }
}

export async function tickStaleSessionAutoRefreshScheduler(
    deps: StaleRefreshExecutionDeps = {},
): Promise<{ triggered: boolean; summary?: StaleRefreshRunSummary }> {
    const nowMs = (deps.now ?? Date.now)();
    const filePath = deps.statePath ?? defaultStorePath();
    const state = loadState(filePath);
    if (!state.config.enabled || activeRunPromise) {
        return { triggered: false };
    }
    const check = evaluateStaleRefreshWindow(nowMs, state.config);
    if (!check.inWindow) {
        return { triggered: false };
    }
    if (state.lastRunDate === check.windowDate) {
        return { triggered: false };
    }
    const summary = await executeStaleSessionAutoRefresh({
        trigger: 'scheduled',
        windowDate: check.windowDate,
        deps,
    });
    return { triggered: true, summary };
}

export function startStaleSessionAutoRefreshScheduler(
    intervalMs = 30_000,
    deps: StaleRefreshExecutionDeps = {},
): () => void {
    const timer = setInterval(() => {
        void tickStaleSessionAutoRefreshScheduler(deps).catch((err) => {
            log({ module: 'maintenance', level: 'error' }, `Stale-session auto-refresh tick failed: ${err}`);
        });
    }, intervalMs);
    if (typeof timer.unref === 'function') {
        timer.unref();
    }
    log({ module: 'maintenance' }, `Started stale-session auto-refresh scheduler (${formatWindowLabel(loadState(deps.statePath).config)})`);
    return () => clearInterval(timer);
}

async function requireFullAdmin(request: { userId: string; runtimeScope?: unknown }) {
    if (request.runtimeScope) {
        throw new AccessError(403, 'runtime_scope_forbidden', '会话级令牌无权访问系统维护配置');
    }
    const actor = await db.account.findUnique({
        where: { id: request.userId },
        select: { id: true, role: true, enabled: true },
    });
    if (!actor?.enabled || actor.role !== 'admin') {
        throw new AccessError(403, 'admin_required', '仅主管理员可配置或执行全站定时维护任务');
    }
    return actor;
}

const updateConfigBodySchema = z.object({
    enabled: z.boolean().optional(),
    timezone: z.string().min(1).max(64).optional(),
    windowStartHour: z.number().int().min(0).max(23).optional(),
    windowStartMinute: z.number().int().min(0).max(59).optional(),
    windowDurationMinutes: z.number().int().min(1).max(60).optional(),
    scope: z.enum(['all', 'owner', 'shared']).optional(),
    notifyAdmin: z.boolean().optional(),
}).strict();

export function registerStaleRefreshMaintenanceRoutes(
    app: FastifyInstance,
    deps: StaleRefreshExecutionDeps = {},
) {
    app.get('/v1/lmc/admin/maintenance/stale-refresh', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            await requireFullAdmin(request as any);
            return reply.send(getStaleRefreshStatus(deps.statePath));
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            log({ module: 'api', level: 'error' }, `Failed to read stale refresh config: ${error}`);
            return reply.code(500).send({ error: '读取定时刷新配置失败' });
        }
    });

    app.put('/v1/lmc/admin/maintenance/stale-refresh', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const actor = await requireFullAdmin(request as any);
            const body = updateConfigBodySchema.parse(request.body ?? {});
            const status = updateStaleRefreshConfig(body, actor.id, deps.statePath);
            if (!deps.statePath) {
                await db.lmcAccessAudit.create({
                    data: {
                        actorId: actor.id,
                        kind: 'maintenance',
                        targetId: 'stale-session-auto-refresh',
                        action: 'admin.maintenance.stale_refresh_config',
                        after: {
                            enabled: status.config.enabled,
                            timezone: status.config.timezone,
                            windowStartHour: status.config.windowStartHour,
                            windowStartMinute: status.config.windowStartMinute,
                            windowDurationMinutes: status.config.windowDurationMinutes,
                            scope: status.config.scope,
                            notifyAdmin: status.config.notifyAdmin,
                        },
                    },
                }).catch(() => {});
            }
            return reply.send(status);
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            if (error instanceof z.ZodError) {
                return reply.code(400).send({ error: '时间或参数格式无效' });
            }
            log({ module: 'api', level: 'error' }, `Failed to update stale refresh config: ${error}`);
            return reply.code(500).send({ error: '保存定时刷新配置失败' });
        }
    });

    app.post('/v1/lmc/admin/maintenance/stale-refresh/run-now', {
        preHandler: app.authenticate,
    }, async (request, reply) => {
        reply.header('Cache-Control', 'no-store');
        try {
            const actor = await requireFullAdmin(request as any);
            const summary = await executeStaleSessionAutoRefresh({
                trigger: 'manual',
                triggeredBy: actor.id,
                deps,
            });
            return reply.send({ ok: true, summary, status: getStaleRefreshStatus(deps.statePath) });
        } catch (error) {
            if (error instanceof AccessError) {
                return reply.code(error.status).send({ error: error.message, code: error.code });
            }
            log({ module: 'api', level: 'error' }, `Manual stale refresh failed: ${error}`);
            return reply.code(500).send({ error: '立即执行旧会话版本对齐失败' });
        }
    });
}
