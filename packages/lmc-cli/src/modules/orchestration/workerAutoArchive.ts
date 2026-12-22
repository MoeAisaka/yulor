import axios from 'axios';
import type { ApiSessionClient } from '@/api/apiSession';
import type { Metadata } from '@/api/types';
import { createHttpKvClient, readRoutinesFromKv } from '@/modules/yulor/routines';
import { boardOf } from './board';
import { logger } from '@/ui/logger';

/** Default grace window (15s) after a hub accepts a worker report before auto-archiving. */
export const DEFAULT_WORKER_ACCEPTED_ARCHIVE_GRACE_MS = 15_000;
/** Default idle fallback (60s) after a worker submits any report (`done`/`blocked`/`failed`) without an explicit review. */
export const DEFAULT_WORKER_REPORT_IDLE_ARCHIVE_MS = 60_000;
/** Default general idle timeout (5m) for unused workers with no in-flight task (e.g. spawned-unused or abandoned rework). */
export const DEFAULT_WORKER_IDLE_SWEEP_MS = 300_000;
/** Periodic interval (30s) for general idle check & post-schedule-disable cleanup. */
export const DEFAULT_WORKER_IDLE_POLL_MS = 30_000;
/** Default idle timeout (4h) before a daemon-managed regular session detaches cleanly to free RAM & active slots. */
export const DEFAULT_SESSION_IDLE_DETACH_MS = 4 * 60 * 60 * 1000;
/** Periodic interval (60s) for checking regular session idle detach. */
export const DEFAULT_SESSION_IDLE_DETACH_POLL_MS = 60_000;

function isGroupBotMetadata(metadata: Metadata | null | undefined): boolean {
    const bot = (metadata as Record<string, unknown> | null | undefined)?.dingtalkBot;
    return Boolean(bot && typeof bot === 'object' && (bot as Record<string, unknown>).mode === 'group');
}

function isHttpForbidden(error: unknown): boolean {
    if (axios.isAxiosError(error)) return error.response?.status === 403;
    const rec = error as { response?: { status?: number }; status?: number } | null | undefined;
    const status = rec?.response?.status ?? rec?.status;
    return status === 403;
}

function readEnvMs(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw || !raw.trim()) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : fallback;
}

export interface NativeScheduleTracker {
    /** Observe a CLI tool call to track active native timers / cron jobs inside this session. */
    observeToolCall: (toolName: string, input: unknown, callId?: string) => void;
    /** Returns true while this session holds at least one active native cron or unexpired timer. */
    hasActiveSchedules: () => boolean;
}

const NATIVE_SCHEDULE_CREATE_RE = /(?:^|__)(?:schedule|croncreate|schedulewakeup)$/i;
const NATIVE_SCHEDULE_CANCEL_RE = /(?:^|__)(?:manage_task|crondelete)$/i;

/**
 * Lightweight tracker for native CLI in-session timers & cron schedules
 * (Antigravity `schedule`/`manage_task`, Claude `CronCreate`/`CronDelete`) so
 * workers hosting active timers/crons are kept online automatically.
 */
export function createNativeScheduleTracker(now: () => number = () => Date.now()): NativeScheduleTracker {
    let activeCronCount = 0;
    const activeTimerExpirations: number[] = [];

    const pruneExpiredTimers = () => {
        const current = now();
        for (let i = activeTimerExpirations.length - 1; i >= 0; i--) {
            if (activeTimerExpirations[i] <= current) {
                activeTimerExpirations.splice(i, 1);
            }
        }
    };

    return {
        observeToolCall(toolName: string, input: unknown) {
            const name = toolName.trim();
            if (!name) return;
            const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : null;
            if (NATIVE_SCHEDULE_CREATE_RE.test(name)) {
                if (!obj) {
                    activeCronCount += 1;
                    return;
                }
                const cronExpr = obj.CronExpression ?? obj.cronExpression ?? obj.cron ?? obj.schedule;
                const isDaemon = obj.IsDaemon === true || obj.isDaemon === true;
                const durationSec = typeof obj.DurationSeconds === 'number'
                    ? obj.DurationSeconds
                    : typeof obj.durationSeconds === 'number'
                        ? obj.durationSeconds
                        : typeof obj.delaySeconds === 'number'
                            ? obj.delaySeconds
                            : null;
                if ((typeof cronExpr === 'string' && cronExpr.trim().length > 0) || isDaemon) {
                    activeCronCount += 1;
                } else if (durationSec !== null && Number.isFinite(durationSec) && durationSec > 0) {
                    // Add a 10s buffer after the timer's scheduled fire time so the wakeup turn starts cleanly.
                    activeTimerExpirations.push(now() + Math.trunc(durationSec * 1000) + 10_000);
                } else {
                    activeCronCount += 1;
                }
                return;
            }
            if (NATIVE_SCHEDULE_CANCEL_RE.test(name)) {
                const action = typeof obj?.Action === 'string' ? obj.Action.toLowerCase() : typeof obj?.action === 'string' ? obj.action.toLowerCase() : '';
                if (/crondelete$/i.test(name) || action === 'kill' || action === 'cancel') {
                    if (activeCronCount > 0) {
                        activeCronCount -= 1;
                    } else if (activeTimerExpirations.length > 0) {
                        activeTimerExpirations.pop();
                    }
                }
            }
        },
        hasActiveSchedules() {
            pruneExpiredTimers();
            return activeCronCount > 0 || activeTimerExpirations.length > 0;
        },
    };
}

export interface WorkerAutoArchiveOptions {
    session: Pick<ApiSessionClient, 'sessionId' | 'getMetadata' | 'updateMetadata'> & { emit?: (event: string) => boolean };
    token: string;
    serverUrl: string;
    /** Optional check returning true if the worker is currently executing a turn. */
    isBusy?: () => boolean;
    /** Optional check returning true if the worker has an active scheduled task (native timer/cron or custom). */
    hasActiveScheduledTask?: () => boolean | Promise<boolean>;
    /** Optional override for reading whether an enabled Yulor routine targets this session (primarily for tests). */
    hasEnabledRoutine?: (sessionId: string) => boolean | Promise<boolean>;
    /** Invoked after archive metadata/API persistence succeeds to stop the runner cleanly. */
    onArchiveExit?: () => void;
    /** Optional HTTP archive override for tests. */
    archiveRemote?: (sessionId: string) => Promise<void>;
    acceptedGraceMs?: number;
    reportIdleMs?: number;
    /** General idle timeout (default 3m) to reclaim unused workers with no dispatched task. Set 0 to disable. */
    idleSweepMs?: number;
    /** Polling interval for the general idle sweeper (default 30s). */
    idlePollMs?: number;
    now?: () => number;
}

export interface WorkerAutoArchiveController {
    /** Arm short grace archive (default 15s) after hub review accepts the task. */
    scheduleAfterAccepted: () => void;
    /** Arm fallback idle archive (default 60s) after worker delivers a report (`done`/`blocked`/`failed`). */
    scheduleAfterReportDone: (taskId?: string) => void;
    /** Reset the general idle timestamp (e.g. when a task, config, or user prompt arrives). */
    touchActivity: () => void;
    /** Cancel any pending auto-archive timer (e.g. new task, rework, or user message arrived). */
    cancel: (reason?: string) => void;
    /** Permanently stop the controller on process shutdown. */
    stop: () => void;
    /** Currently armed trigger kind, for diagnostics/tests. */
    pendingKind: () => 'accepted' | 'report-idle' | null;
}

function hasInFlightBoardTask(metadata: Metadata | null): boolean {
    return boardOf(metadata?.orchestration).some((entry) => entry.state === 'dispatched');
}

function hasMetadataActiveSchedule(metadata: Metadata | null): boolean {
    if (!metadata || typeof metadata !== 'object') return false;
    const raw = metadata as Record<string, unknown>;
    if (raw.hasActiveSchedule === true || raw.keepAliveForSchedule === true) return true;
    if (typeof raw.activeScheduleCount === 'number' && raw.activeScheduleCount > 0) return true;
    return false;
}

/**
 * Automatic worker lifecycle recycler:
 *   - 15s grace window after hub `review_report(accepted)`
 *   - 60s idle fallback after worker `report_task(done|blocked|failed)`
 *   - 3m general idle sweep for unused workers with no in-flight task
 *
 * Workers hosting any active scheduled task (enabled Yulor 24/7 routine in KV
 * targeting this session, active native CLI cron/timer, or metadata schedule flag)
 * are automatically kept online and exempt from auto-archiving until their
 * scheduled tasks are disabled, cancelled, or expired.
 */
export function createWorkerAutoArchive(options: WorkerAutoArchiveOptions): WorkerAutoArchiveController {
    const acceptedGraceMs = options.acceptedGraceMs ?? readEnvMs('LMC_WORKER_ARCHIVE_GRACE_MS', DEFAULT_WORKER_ACCEPTED_ARCHIVE_GRACE_MS);
    const reportIdleMs = options.reportIdleMs ?? readEnvMs('LMC_WORKER_IDLE_ARCHIVE_MS', DEFAULT_WORKER_REPORT_IDLE_ARCHIVE_MS);
    const idleSweepMs = options.idleSweepMs ?? readEnvMs('LMC_WORKER_IDLE_SWEEP_MS', DEFAULT_WORKER_IDLE_SWEEP_MS);
    const idlePollMs = options.idlePollMs ?? readEnvMs('LMC_WORKER_IDLE_POLL_MS', DEFAULT_WORKER_IDLE_POLL_MS);
    const now = options.now ?? (() => Date.now());

    const archiveRemote = options.archiveRemote ?? (async (sessionId: string) => {
        if (!options.token || !options.serverUrl) return;
        await axios.post(
            `${options.serverUrl}/v1/sessions/${encodeURIComponent(sessionId)}/archive`,
            {},
            {
                headers: { Authorization: `Bearer ${options.token}` },
                timeout: 5_000,
            },
        );
    });

    const checkEnabledRoutine = options.hasEnabledRoutine ?? (async (sessionId: string) => {
        if (!options.token || !options.serverUrl) return false;
        const kv = createHttpKvClient(options.token, options.serverUrl);
        const { routines } = await readRoutinesFromKv(kv);
        return routines.some((routine) => routine.enabled && routine.sessionId === sessionId);
    });

    let stopped = false;
    let archiving = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let idleInterval: ReturnType<typeof setInterval> | null = null;
    let currentKind: 'accepted' | 'report-idle' | null = null;
    let currentDeadline = 0;
    let lastActivityAt = now();

    const clearTimer = () => {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        currentKind = null;
        currentDeadline = 0;
    };

    const clearIdleInterval = () => {
        if (idleInterval) {
            clearInterval(idleInterval);
            idleInterval = null;
        }
    };

    const hasActiveScheduledTask = async (metadata: Metadata | null): Promise<boolean> => {
        if (hasMetadataActiveSchedule(metadata)) return true;
        if (options.hasActiveScheduledTask) {
            try {
                if (await options.hasActiveScheduledTask()) return true;
            } catch (error) {
                logger.debug(`[worker-auto-archive] Native schedule check failed for ${options.session.sessionId}; keeping online defensively:`, error);
                return true;
            }
        }
        if (isGroupBotMetadata(metadata)) return false;
        try {
            if (await checkEnabledRoutine(options.session.sessionId)) return true;
        } catch (error) {
            if (isHttpForbidden(error)) return false;
            // Fail safe: on transient KV errors, keep the worker alive for this tick;
            // the periodic idle sweeper will retry once connectivity recovers.
            logger.debug(`[worker-auto-archive] Routine KV check failed for ${options.session.sessionId}; deferring archive:`, error);
            return true;
        }
        return false;
    };

    const executeArchive = async (kind: 'accepted' | 'report-idle' | 'idle-sweep') => {
        if (kind !== 'idle-sweep') {
            clearTimer();
        }
        if (stopped || archiving) return;
        const metadata = options.session.getMetadata();
        if (metadata?.orchestration?.role !== 'worker') return;
        if (options.isBusy?.()) {
            lastActivityAt = now();
            logger.debug(`[worker-auto-archive] Skipping ${kind} archive for ${options.session.sessionId}: worker is busy`);
            return;
        }
        if (hasInFlightBoardTask(metadata)) {
            lastActivityAt = now();
            logger.debug(`[worker-auto-archive] Skipping ${kind} archive for ${options.session.sessionId}: dispatched task on board`);
            return;
        }
        if (await hasActiveScheduledTask(metadata)) {
            lastActivityAt = now();
            logger.debug(`[worker-auto-archive] Keeping worker ${options.session.sessionId} online (${kind}): active scheduled task present`);
            return;
        }
        if (stopped || archiving) return;
        archiving = true;
        clearTimer();
        clearIdleInterval();
        const reason = kind === 'accepted'
            ? 'Auto-archived after task accepted'
            : kind === 'report-idle'
                ? 'Auto-archived after post-report idle'
                : 'Auto-archived after worker idle timeout';
        try {
            await options.session.updateMetadata((m) => {
                if (m.orchestration?.role !== 'worker') return m;
                return {
                    ...m,
                    lifecycleState: 'archived',
                    lifecycleStateSince: now(),
                    archivedBy: 'auto-worker',
                    archiveReason: reason,
                };
            }, { strict: true });
        } catch (error) {
            logger.debug(`[worker-auto-archive] Metadata archive write failed for ${options.session.sessionId}:`, error);
            archiving = false;
            return;
        }
        try {
            await archiveRemote(options.session.sessionId);
        } catch (error) {
            logger.debug(`[worker-auto-archive] Server archive POST best-effort failed for ${options.session.sessionId}:`, error);
        }
        logger.debug(`[worker-auto-archive] Worker ${options.session.sessionId} archived (${kind}); exiting gracefully.`);
        if (options.onArchiveExit) {
            options.onArchiveExit();
        } else {
            options.session.emit?.('archived');
        }
    };

    const arm = (kind: 'accepted' | 'report-idle', delayMs: number) => {
        if (stopped || archiving) return;
        if (options.session.getMetadata()?.orchestration?.role !== 'worker') return;
        const deadline = now() + Math.max(0, delayMs);
        // Never replace an already-sooner archive timer (e.g. accepted 15s beats report-idle 60s).
        if (timer && currentDeadline > 0 && currentDeadline <= deadline) return;
        clearTimer();
        currentKind = kind;
        currentDeadline = deadline;
        timer = setTimeout(() => {
            void executeArchive(kind);
        }, Math.max(0, delayMs));
        timer.unref?.();
    };

    // Periodic general idle sweeper: reclaims spawned-but-unused workers, abandoned
    // rework workers, or workers whose scheduled routines were later disabled.
    if (idleSweepMs > 0 && idlePollMs > 0) {
        idleInterval = setInterval(() => {
            if (stopped || archiving) return;
            const metadata = options.session.getMetadata();
            if (metadata?.orchestration?.role !== 'worker') return;
            if (options.isBusy?.() || hasInFlightBoardTask(metadata)) {
                lastActivityAt = now();
                return;
            }
            if (now() - lastActivityAt >= idleSweepMs) {
                void executeArchive('idle-sweep');
            }
        }, Math.max(1_000, idlePollMs));
        idleInterval.unref?.();
    }

    return {
        scheduleAfterAccepted: () => arm('accepted', acceptedGraceMs),
        scheduleAfterReportDone: () => arm('report-idle', reportIdleMs),
        touchActivity: () => {
            lastActivityAt = now();
        },
        cancel: (reason?: string) => {
            lastActivityAt = now();
            if (timer) {
                logger.debug(`[worker-auto-archive] Cancelled pending ${currentKind} archive for ${options.session.sessionId}${reason ? ` (${reason})` : ''}`);
                clearTimer();
            }
        },
        stop: () => {
            stopped = true;
            clearTimer();
            clearIdleInterval();
        },
        pendingKind: () => currentKind,
    };
}

export interface IdleSessionDetachOptions {
    session: Pick<ApiSessionClient, 'sessionId' | 'getMetadata'>;
    token: string;
    serverUrl: string;
    /** Only daemon-spawned sessions auto-detach; interactive terminal sessions stay alive. */
    enabled: boolean;
    /** Returns true while a turn is active or thinking. */
    isBusy?: () => boolean;
    /** Returns true when queued prompts (including held/editing prompts) are waiting. */
    hasQueuedMessages?: () => boolean;
    /** Returns true when native CLI timers/crons are active inside this session. */
    hasActiveScheduledTask?: () => boolean | Promise<boolean>;
    /** Optional override for checking enabled Yulor routines in KV (primarily for tests). */
    hasEnabledRoutine?: (sessionId: string) => boolean | Promise<boolean>;
    /** Invoked to exit the runner cleanly (sending session-end WITHOUT archiving). */
    onIdleDetachExit: () => void;
    idleDetachMs?: number;
    pollMs?: number;
    now?: () => number;
}

export interface IdleSessionDetachController {
    touchActivity: () => void;
    stop: () => void;
}

/**
 * Automatic idle detacher for regular (non-worker) daemon-spawned sessions.
 *
 * After `LMC_SESSION_IDLE_DETACH_MS` (default 4h) of complete inactivity with
 * no running turn, no queued messages, and no active scheduled routines/timers,
 * cleanly detaches the resident CLI wrapper (marking the session inactive on
 * the server WITHOUT archiving or hiding it) so memory and active concurrency
 * slots are reclaimed while 1-click Resume preserves full conversation history.
 */
export function createIdleSessionDetacher(options: IdleSessionDetachOptions): IdleSessionDetachController {
    const idleDetachMs = options.idleDetachMs ?? readEnvMs('LMC_SESSION_IDLE_DETACH_MS', DEFAULT_SESSION_IDLE_DETACH_MS);
    const pollMs = options.pollMs ?? readEnvMs('LMC_SESSION_IDLE_DETACH_POLL_MS', DEFAULT_SESSION_IDLE_DETACH_POLL_MS);
    const now = options.now ?? (() => Date.now());

    if (!options.enabled || idleDetachMs <= 0 || pollMs <= 0) {
        return { touchActivity: () => {}, stop: () => {} };
    }

    const checkEnabledRoutine = options.hasEnabledRoutine ?? (async (sessionId: string) => {
        if (!options.token || !options.serverUrl) return false;
        const kv = createHttpKvClient(options.token, options.serverUrl);
        const { routines } = await readRoutinesFromKv(kv);
        return routines.some((routine) => routine.enabled && routine.sessionId === sessionId);
    });

    let stopped = false;
    let detaching = false;
    let checking = false;
    let lastActivityAt = now();

    const interval = setInterval(() => {
        if (stopped || detaching || checking) return;
        const metadata = options.session.getMetadata();
        // Worker sessions use the shorter worker auto-archive lifecycle.
        if (metadata?.orchestration?.role === 'worker') return;
        if ((metadata as Record<string, unknown> | null)?.keepAlive === true) {
            lastActivityAt = now();
            return;
        }
        if (options.isBusy?.() || options.hasQueuedMessages?.()) {
            lastActivityAt = now();
            return;
        }
        if (now() - lastActivityAt < idleDetachMs) return;

        checking = true;
        void (async () => {
            try {
                if (hasMetadataActiveSchedule(metadata)) {
                    lastActivityAt = now();
                    return;
                }
                if (options.hasActiveScheduledTask) {
                    try {
                        if (await options.hasActiveScheduledTask()) {
                            lastActivityAt = now();
                            return;
                        }
                    } catch {
                        // Fail safe: keep online on transient schedule check failure.
                        return;
                    }
                }
                if (!isGroupBotMetadata(metadata)) {
                    try {
                        if (await checkEnabledRoutine(options.session.sessionId)) {
                            lastActivityAt = now();
                            return;
                        }
                    } catch (error) {
                        // A 403 means this credential cannot own routines (e.g. group bot); allow idle detach.
                        if (!isHttpForbidden(error)) {
                            // Fail safe: keep online on transient KV failure.
                            return;
                        }
                    }
                }
                if (stopped || detaching) return;
                if (options.isBusy?.() || options.hasQueuedMessages?.()) {
                    lastActivityAt = now();
                    return;
                }
                if (now() - lastActivityAt < idleDetachMs) return;
                detaching = true;
                clearInterval(interval);
                logger.debug(`[session-idle-detach] Detaching idle session ${options.session.sessionId} after ${Math.round(idleDetachMs / 60_000)}m inactivity (context preserved for 1-click resume)`);
                options.onIdleDetachExit();
            } finally {
                checking = false;
            }
        })();
    }, Math.max(1_000, pollMs));
    interval.unref?.();

    return {
        touchActivity: () => {
            lastActivityAt = now();
        },
        stop: () => {
            stopped = true;
            clearInterval(interval);
        },
    };
}
