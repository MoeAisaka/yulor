import axios from 'axios';
import { sanitizeSleepLabel, type AgentSleepState } from 'lmc-wire';
import type { ApiSessionClient } from '@/api/apiSession';
import type { Metadata } from '@/api/types';
import { createHttpKvClient, findNextCronRunMs, readRoutinesFromKv } from '@/modules/yulor/routines';
import { boardOf, hasUnreviewedChildren } from './board';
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

export interface NativeScheduleTrackerOptions {
    now?: () => number;
    onChange?: (state: AgentSleepState | null) => void;
}

export interface NativeScheduleTracker {
    /** Observe a CLI tool call to track active native timers / cron jobs inside this session. */
    observeToolCall: (toolName: string, input: unknown, callId?: string) => void;
    /** Observe a CLI tool result to roll back failed schedule calls or bind returned task IDs. */
    observeToolResult: (callId: string | undefined, result: unknown, isError?: boolean) => void;
    /** Notify that an autonomous wakeup turn started (consumes fired or conditionally cancelled one-shot timers). */
    onAutonomousWakeup: () => void;
    /** Re-evaluate active timers/crons (prunes expired timers, advances cron nextWakeAt, and notifies if changed). */
    refresh: () => void;
    /** Returns the highest-priority active sleep/wait summary for UI capsule rendering, or null when not sleeping. */
    getSleepState: () => AgentSleepState | null;
    /** Returns true while this session holds at least one active native cron or unexpired timer. */
    hasActiveSchedules: () => boolean;
    /** Clears tracked in-memory schedules (e.g. when a backend subprocess restarts) without disposing the tracker. */
    clear: () => void;
    /** Clears internal timers and emits null sleep state on shutdown. */
    dispose: () => void;
}

const NATIVE_SCHEDULE_CREATE_RE = /(?:^|__)(?:schedule|croncreate|schedulewakeup)$/i;
const NATIVE_SCHEDULE_CANCEL_RE = /(?:^|__)(?:manage_task|crondelete)$/i;
const MAX_TRACKED_SCHEDULES = 64;
const MAX_TIMER_DURATION_SEC = 30 * 24 * 60 * 60;
const KEEP_ALIVE_AFTER_WAKE_MS = 10_000;
const MAX_NODE_TIMEOUT_MS = 2_147_483_000;
const TASK_ID_EXTRACT_RE = /\b(?:task[_-]?id|job[_-]?id|schedule[_-]?id|id)\s*[:=]\s*["']?([A-Za-z0-9._:/-]{3,80})["']?/i;
const CLAUDE_CRON_ID_EXTRACT_RE = /\bScheduled (?:recurring job|one-shot task) ([A-Za-z0-9_-]{3,80})\b/i;
const NUMERIC_STRING_RE = /^\d+(?:\.\d+)?$/;

function unwrapEncodedArg(value: unknown): unknown {
    if (typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        try {
            return JSON.parse(trimmed);
        } catch {
            return value;
        }
    }
    return value;
}

function asArgString(value: unknown): string | undefined {
    const unwrapped = unwrapEncodedArg(value);
    if (typeof unwrapped !== 'string') return undefined;
    const trimmed = unwrapped.trim();
    return trimmed.length > 0 ? trimmed : undefined;
}

function asArgPositiveNumber(value: unknown): number | null {
    const unwrapped = unwrapEncodedArg(value);
    if (typeof unwrapped === 'number') {
        return Number.isFinite(unwrapped) && unwrapped > 0 ? unwrapped : null;
    }
    if (typeof unwrapped === 'string') {
        const trimmed = unwrapped.trim();
        if (NUMERIC_STRING_RE.test(trimmed)) {
            const parsed = Number(trimmed);
            return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
        }
    }
    return null;
}

function asArgBoolean(value: unknown): boolean | undefined {
    const unwrapped = unwrapEncodedArg(value);
    if (typeof unwrapped === 'boolean') return unwrapped;
    if (typeof unwrapped === 'string') {
        const lower = unwrapped.trim().toLowerCase();
        if (lower === 'true') return true;
        if (lower === 'false') return false;
    }
    return undefined;
}

interface TrackedScheduleEntry {
    callId: string | null;
    taskId: string | null;
    kind: 'timer' | 'cron' | 'wakeup';
    startedAt: number;
    wakeAt: number | null;
    keepAliveUntil: number | null;
    cronExpression?: string;
    label?: string;
    hasEarlyCancelCondition: boolean;
}

function isErrorToolResult(result: unknown, isError?: boolean): boolean {
    if (isError === true) return true;
    if (typeof result === 'string') {
        return /^(?:error|failed|invalid)\s*[:：]/i.test(result.trim());
    }
    if (result && typeof result === 'object') {
        const rec = result as Record<string, unknown>;
        if (rec.isError === true || rec.is_error === true) return true;
        if (typeof rec.error === 'string' && rec.error.trim().length > 0) return true;
    }
    return false;
}

function extractTaskIdFromString(text: string): string | null {
    const claudeMatch = CLAUDE_CRON_ID_EXTRACT_RE.exec(text);
    if (claudeMatch?.[1]) return claudeMatch[1];
    const genericMatch = TASK_ID_EXTRACT_RE.exec(text);
    return genericMatch?.[1] ?? null;
}

function extractReturnedTaskId(result: unknown): string | null {
    if (typeof result === 'string') {
        return extractTaskIdFromString(result);
    }
    if (Array.isArray(result)) {
        for (const item of result) {
            if (typeof item === 'string') {
                const hit = extractTaskIdFromString(item);
                if (hit) return hit;
            } else if (item && typeof item === 'object') {
                const rec = item as Record<string, unknown>;
                if (typeof rec.text === 'string') {
                    const hit = extractTaskIdFromString(rec.text);
                    if (hit) return hit;
                }
            }
        }
        return null;
    }
    if (result && typeof result === 'object') {
        const rec = result as Record<string, unknown>;
        for (const key of ['taskId', 'TaskId', 'jobId', 'id']) {
            if (typeof rec[key] === 'string' && rec[key].trim().length >= 2 && rec[key].trim().length <= 80) {
                return rec[key].trim();
            }
        }
        for (const key of ['output', 'text', 'message']) {
            if (typeof rec[key] === 'string') {
                const hit = extractTaskIdFromString(rec[key]);
                if (hit) return hit;
            }
        }
    }
    return null;
}

/**
 * Lightweight tracker for native CLI in-session timers & cron schedules
 * (Antigravity `schedule`/`manage_task`, Claude `ScheduleWakeup`/`CronCreate`/`CronDelete`) so
 * workers hosting active timers/crons are kept online automatically and the UI can
 * render a calm live `∞ Sleeping` countdown capsule.
 */
export function createNativeScheduleTracker(
    nowOrOptions: (() => number) | NativeScheduleTrackerOptions = () => Date.now(),
): NativeScheduleTracker {
    const now = typeof nowOrOptions === 'function' ? nowOrOptions : (nowOrOptions.now ?? (() => Date.now()));
    const onChange = typeof nowOrOptions === 'function' ? undefined : nowOrOptions.onChange;

    const entries: TrackedScheduleEntry[] = [];
    let expiryTimer: ReturnType<typeof setTimeout> | null = null;
    let lastEmittedJson = 'null';
    let disposed = false;

    const clearExpiryTimer = () => {
        if (expiryTimer !== null) {
            clearTimeout(expiryTimer);
            expiryTimer = null;
        }
    };

    const pruneEntries = (current: number) => {
        for (let i = entries.length - 1; i >= 0; i--) {
            const entry = entries[i];
            if (entry.keepAliveUntil !== null && entry.keepAliveUntil <= current) {
                entries.splice(i, 1);
                continue;
            }
            if (entry.kind === 'cron' && entry.cronExpression && entry.wakeAt !== null && entry.wakeAt <= current) {
                entry.wakeAt = findNextCronRunMs(entry.cronExpression, current);
            }
        }
    };

    const computeSleepState = (current: number): AgentSleepState | null => {
        // Active entries eligible for UI sleep pill (unexpired one-shot timers/wakeups or active crons)
        const visible: TrackedScheduleEntry[] = [];
        for (const entry of entries) {
            if (entry.kind === 'cron') {
                visible.push(entry);
            } else if (entry.wakeAt !== null && entry.wakeAt > current) {
                visible.push(entry);
            }
        }
        if (visible.length === 0) return null;

        // Prefer the entry waking soonest; tie-break by most recently scheduled.
        let chosen = visible[0];
        for (let i = 1; i < visible.length; i++) {
            const cand = visible[i];
            const chosenWake = chosen.wakeAt ?? Number.POSITIVE_INFINITY;
            const candWake = cand.wakeAt ?? Number.POSITIVE_INFINITY;
            if (candWake < chosenWake || (candWake === chosenWake && cand.startedAt >= chosen.startedAt)) {
                chosen = cand;
            }
        }

        return {
            kind: chosen.kind,
            startedAt: chosen.startedAt,
            wakeAt: chosen.wakeAt,
            ...(chosen.label ? { label: chosen.label } : {}),
            ...(chosen.cronExpression ? { cronExpression: chosen.cronExpression } : {}),
            count: Math.min(visible.length, MAX_TRACKED_SCHEDULES),
        };
    };

    const rearmExpiryTimer = (current: number) => {
        clearExpiryTimer();
        if (disposed || !onChange) return;
        let nextCheckAt = Number.POSITIVE_INFINITY;
        for (const entry of entries) {
            if (entry.kind !== 'cron' && entry.wakeAt !== null && entry.wakeAt > current) {
                nextCheckAt = Math.min(nextCheckAt, entry.wakeAt + 150);
            } else if (entry.kind === 'cron' && entry.wakeAt !== null && entry.wakeAt > current) {
                nextCheckAt = Math.min(nextCheckAt, entry.wakeAt + 1_500);
            }
        }
        if (!Number.isFinite(nextCheckAt)) return;
        const delayMs = Math.max(50, Math.min(MAX_NODE_TIMEOUT_MS, nextCheckAt - current));
        expiryTimer = setTimeout(() => {
            expiryTimer = null;
            if (disposed) return;
            const t = now();
            pruneEntries(t);
            emitIfChanged(t);
            rearmExpiryTimer(t);
        }, delayMs);
        expiryTimer.unref?.();
    };

    const emitIfChanged = (current: number) => {
        if (!onChange) return;
        const next = disposed ? null : computeSleepState(current);
        const serialized = JSON.stringify(next ?? null);
        if (serialized === lastEmittedJson) return;
        lastEmittedJson = serialized;
        onChange(next);
    };

    const syncAfterMutation = () => {
        const current = now();
        pruneEntries(current);
        emitIfChanged(current);
        rearmExpiryTimer(current);
    };

    return {
        observeToolCall(toolName: string, input: unknown, callId?: string) {
            if (disposed) return;
            const name = toolName.trim();
            if (!name) return;
            const obj = input && typeof input === 'object' ? (input as Record<string, unknown>) : null;
            if (NATIVE_SCHEDULE_CREATE_RE.test(name)) {
                const current = now();
                const isWakeupTool = /schedulewakeup$/i.test(name);
                const rawLabel = obj ? asArgString(obj.Prompt ?? obj.prompt ?? obj.reason ?? obj.label) : undefined;
                const label = sanitizeSleepLabel(rawLabel);
                const fullCronExpr = obj ? asArgString(obj.CronExpression ?? obj.cronExpression ?? obj.cron ?? obj.schedule) : undefined;
                const publishedCronExpr = fullCronExpr ? fullCronExpr.slice(0, 64) : undefined;
                const isDaemon = asArgBoolean(obj?.IsDaemon ?? obj?.isDaemon) === true;
                const recurring = asArgBoolean(obj?.recurring);
                const rawDuration = asArgPositiveNumber(obj?.DurationSeconds ?? obj?.durationSeconds ?? obj?.delaySeconds);
                const durationSec = rawDuration !== null ? Math.min(rawDuration, MAX_TIMER_DURATION_SEC) : null;
                const condStr = asArgString(obj?.TimerCondition ?? obj?.timerCondition)?.toLowerCase() ?? '';
                const hasEarlyCancelCondition = condStr.length > 0 && condStr !== 'never';

                // Claude `ScheduleWakeup`: re-arming replaces any pending wakeup, and `stop: true`
                // (or an empty wakeup without a positive delay) ends the self-paced sleep loop.
                if (isWakeupTool) {
                    for (let i = entries.length - 1; i >= 0; i--) {
                        if (entries[i].kind === 'wakeup') entries.splice(i, 1);
                    }
                    if (asArgBoolean(obj?.stop) === true || durationSec === null) {
                        syncAfterMutation();
                        return;
                    }
                }

                let entry: TrackedScheduleEntry;
                if (fullCronExpr) {
                    const nextWakeAt = findNextCronRunMs(fullCronExpr, current);
                    if (nextWakeAt === null) {
                        // Invalid or impossible cron (e.g. Feb 30): never pin a permanent empty sleep state.
                        syncAfterMutation();
                        return;
                    }
                    if (recurring === false) {
                        entry = {
                            callId: callId ?? null,
                            taskId: null,
                            kind: 'timer',
                            startedAt: current,
                            wakeAt: nextWakeAt,
                            keepAliveUntil: nextWakeAt + KEEP_ALIVE_AFTER_WAKE_MS,
                            ...(publishedCronExpr ? { cronExpression: publishedCronExpr } : {}),
                            ...(label ? { label } : {}),
                            hasEarlyCancelCondition: false,
                        };
                    } else {
                        entry = {
                            callId: callId ?? null,
                            taskId: null,
                            kind: 'cron',
                            startedAt: current,
                            wakeAt: nextWakeAt,
                            keepAliveUntil: null,
                            ...(publishedCronExpr ? { cronExpression: publishedCronExpr } : {}),
                            ...(label ? { label } : {}),
                            hasEarlyCancelCondition: false,
                        };
                    }
                } else if (isDaemon) {
                    entry = {
                        callId: callId ?? null,
                        taskId: null,
                        kind: 'cron',
                        startedAt: current,
                        wakeAt: null,
                        keepAliveUntil: null,
                        ...(label ? { label } : {}),
                        hasEarlyCancelCondition: false,
                    };
                } else if (durationSec !== null) {
                    const wakeAt = current + Math.trunc(durationSec * 1000);
                    entry = {
                        callId: callId ?? null,
                        taskId: null,
                        kind: isWakeupTool ? 'wakeup' : 'timer',
                        startedAt: current,
                        wakeAt,
                        keepAliveUntil: wakeAt + KEEP_ALIVE_AFTER_WAKE_MS,
                        ...(label ? { label } : {}),
                        hasEarlyCancelCondition,
                    };
                } else {
                    entry = {
                        callId: callId ?? null,
                        taskId: null,
                        kind: 'cron',
                        startedAt: current,
                        wakeAt: null,
                        keepAliveUntil: null,
                        ...(label ? { label } : {}),
                        hasEarlyCancelCondition: false,
                    };
                }

                // Replace duplicate callId if observed twice, and bound total list size.
                if (callId) {
                    const existingIdx = entries.findIndex((e) => e.callId === callId);
                    if (existingIdx >= 0) entries.splice(existingIdx, 1);
                }
                entries.push(entry);
                if (entries.length > MAX_TRACKED_SCHEDULES) {
                    entries.splice(0, entries.length - MAX_TRACKED_SCHEDULES);
                }
                syncAfterMutation();
                return;
            }
            if (NATIVE_SCHEDULE_CANCEL_RE.test(name)) {
                const action = asArgString(obj?.Action ?? obj?.action)?.toLowerCase() ?? '';
                if (/crondelete$/i.test(name) || action === 'kill' || action === 'cancel') {
                    const targetId = asArgString(obj?.TaskId ?? obj?.taskId ?? obj?.id) ?? '';
                    let removed = false;
                    if (targetId) {
                        const idx = entries.findIndex((e) => e.taskId === targetId || e.callId === targetId);
                        if (idx >= 0) {
                            entries.splice(idx, 1);
                            removed = true;
                        } else {
                            // Unmatched explicit targetId: only fall back to a cron whose taskId was never captured
                            // (never remove a schedule with a different known taskId or pop an unrelated one-shot timer).
                            for (let i = entries.length - 1; i >= 0; i--) {
                                if (entries[i].kind === 'cron' && entries[i].taskId === null) {
                                    entries.splice(i, 1);
                                    removed = true;
                                    break;
                                }
                            }
                        }
                    } else {
                        // No targetId supplied: remove latest cron first, else latest timer.
                        let cronIdx = -1;
                        for (let i = entries.length - 1; i >= 0; i--) {
                            if (entries[i].kind === 'cron') {
                                cronIdx = i;
                                break;
                            }
                        }
                        if (cronIdx >= 0) {
                            entries.splice(cronIdx, 1);
                            removed = true;
                        } else if (entries.length > 0) {
                            entries.pop();
                            removed = true;
                        }
                    }
                    if (removed) {
                        syncAfterMutation();
                    }
                }
            }
        },
        observeToolResult(callId: string | undefined, result: unknown, isError?: boolean) {
            if (disposed || !callId) return;
            const idx = entries.findIndex((e) => e.callId === callId);
            if (idx < 0) return;
            if (isErrorToolResult(result, isError)) {
                entries.splice(idx, 1);
                syncAfterMutation();
                return;
            }
            const returnedId = extractReturnedTaskId(result);
            if (returnedId) {
                entries[idx].taskId = returnedId;
            }
        },
        onAutonomousWakeup() {
            if (disposed) return;
            const current = now();
            for (let i = entries.length - 1; i >= 0; i--) {
                const entry = entries[i];
                if (entry.kind === 'cron') {
                    if (entry.cronExpression && entry.wakeAt !== null && entry.wakeAt <= current + 60_000) {
                        entry.wakeAt = findNextCronRunMs(entry.cronExpression, current);
                    }
                    continue;
                }
                if (entry.hasEarlyCancelCondition || (entry.wakeAt !== null && entry.wakeAt <= current + 5_000)) {
                    entries.splice(i, 1);
                }
            }
            syncAfterMutation();
        },
        refresh() {
            if (disposed) return;
            syncAfterMutation();
        },
        getSleepState() {
            if (disposed) return null;
            const current = now();
            pruneEntries(current);
            return computeSleepState(current);
        },
        hasActiveSchedules() {
            if (disposed) return false;
            const current = now();
            pruneEntries(current);
            return entries.length > 0;
        },
        clear() {
            if (disposed) return;
            clearExpiryTimer();
            entries.length = 0;
            emitIfChanged(now());
        },
        dispose() {
            if (disposed) return;
            disposed = true;
            clearExpiryTimer();
            entries.length = 0;
            emitIfChanged(now());
        },
    };
}

export interface WorkerAutoArchiveOptions {
    session: Pick<ApiSessionClient, 'sessionId' | 'getMetadata' | 'updateMetadata'> & { emit?: (event: string) => boolean };
    token: string;
    serverUrl: string;
    /** A direct specialist child cannot be woken independently for rework. */
    specialistChild?: boolean;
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
    /** General idle timeout (default 5m) to reclaim unused workers with no dispatched task. Set 0 to disable. */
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
 *   - 5m general idle sweep for unused workers with no in-flight task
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
    let activityRevision = 0;
    const protectedWork = (m: Metadata | null) => hasInFlightBoardTask(m)
        || (options.specialistChild && boardOf(m?.orchestration).some(row =>
            row.state !== 'accepted' && !(row.state === 'rejected' && row.attempt >= 2)));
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
        if (protectedWork(metadata)) {
            lastActivityAt = now();
            logger.debug(`[worker-auto-archive] Skipping ${kind} archive for ${options.session.sessionId}: dispatched task on board`);
            return;
        }
        const revision = activityRevision;
        const hub = metadata.orchestration.hub;
        const eligible = (m: Metadata | null) => !stopped && activityRevision === revision
            && m?.orchestration?.role === 'worker' && m.orchestration.hub.sessionId === hub.sessionId
            && m.orchestration.hub.boundAt === hub.boundAt && !options.isBusy?.()
            && !protectedWork(m) && !hasMetadataActiveSchedule(m);
        if (await hasActiveScheduledTask(metadata)) {
            lastActivityAt = now();
            logger.debug(`[worker-auto-archive] Keeping worker ${options.session.sessionId} online (${kind}): active scheduled task present`);
            return;
        }
        if (archiving || !eligible(options.session.getMetadata())) return;
        // Check timers created while the routine lookup was in flight.
        if (options.hasActiveScheduledTask) {
            try { if (await options.hasActiveScheduledTask()) return; }
            catch { return; }
        }
        if (archiving || !eligible(options.session.getMetadata())) return;
        archiving = true;
        const reason = kind === 'accepted'
            ? 'Auto-archived after task accepted'
            : kind === 'report-idle'
                ? 'Auto-archived after post-report idle'
                : 'Auto-archived after worker idle timeout';
        let committed = false;
        try {
            await options.session.updateMetadata((m) => {
                // Strict CAS may replay against a newer binding or task.
                committed = eligible(m);
                if (!committed) return m;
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
            if (kind !== 'idle-sweep' && eligible(options.session.getMetadata())) arm(kind, Math.max(1_000, idlePollMs));
            return;
        }
        if (!committed || !eligible(options.session.getMetadata())) {
            archiving = false;
            return;
        }
        clearTimer();
        try {
            await archiveRemote(options.session.sessionId);
        } catch {
            logger.debug('[worker-auto-archive] Server archive failed. Retrying after rechecking eligibility.');
            archiving = false;
            if (kind !== 'idle-sweep' && eligible(options.session.getMetadata())) arm(kind, Math.max(1_000, idlePollMs));
            return;
        }
        if (!eligible(options.session.getMetadata())) {
            archiving = false;
            return;
        }
        clearIdleInterval();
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
            if (options.isBusy?.() || protectedWork(metadata)) {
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
            activityRevision++;
            lastActivityAt = now();
        },
        cancel: (reason?: string) => {
            activityRevision++;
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
        if (hasUnreviewedChildren(metadata, !!metadata?.specialist) || (metadata as Record<string, unknown> | null)?.keepAlive === true) {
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
                const latest = options.session.getMetadata();
                if (stopped || detaching || latest?.orchestration?.role === 'worker'
                    || hasUnreviewedChildren(latest, !!latest?.specialist)
                    || (latest as Record<string, unknown> | null)?.keepAlive === true || hasMetadataActiveSchedule(latest)) return;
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
