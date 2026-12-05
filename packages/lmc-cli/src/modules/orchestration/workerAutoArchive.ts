import axios from 'axios';
import type { ApiSessionClient } from '@/api/apiSession';
import type { Metadata } from '@/api/types';
import { boardOf } from './board';
import { logger } from '@/ui/logger';

/** Default grace window (45s) after a hub accepts a worker report before auto-archiving. */
export const DEFAULT_WORKER_ACCEPTED_ARCHIVE_GRACE_MS = 45_000;
/** Default idle fallback (3 min) after a worker submits a `done` report without an explicit review. */
export const DEFAULT_WORKER_REPORT_IDLE_ARCHIVE_MS = 180_000;

function readEnvMs(name: string, fallback: number): number {
    const raw = process.env[name];
    if (!raw || !raw.trim()) return fallback;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 ? Math.trunc(parsed) : fallback;
}

export interface WorkerAutoArchiveOptions {
    session: Pick<ApiSessionClient, 'sessionId' | 'getMetadata' | 'updateMetadata'> & { emit?: (event: string) => boolean };
    token: string;
    serverUrl: string;
    /** Optional check returning true if the worker is currently executing a turn. */
    isBusy?: () => boolean;
    /** Invoked after archive metadata/API persistence succeeds to stop the runner cleanly. */
    onArchiveExit?: () => void;
    /** Optional HTTP archive override for tests. */
    archiveRemote?: (sessionId: string) => Promise<void>;
    acceptedGraceMs?: number;
    reportIdleMs?: number;
    now?: () => number;
}

export interface WorkerAutoArchiveController {
    /** Arm short grace archive (default 45s) after hub review accepts the task. */
    scheduleAfterAccepted: () => void;
    /** Arm fallback idle archive (default 3m) after worker delivers a `done` report. */
    scheduleAfterReportDone: () => void;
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

/**
 * Automatic worker lifecycle recycler:
 *   - 45s grace window after hub `review_report(accepted)`
 *   - 3m idle fallback after worker `report_task(done)`
 *
 * Cancels immediately whenever new work arrives. When triggered, persists
 * `lifecycleState: 'archived'` + calls `POST /v1/sessions/:id/archive` and
 * triggers graceful runner shutdown so idle workers hold zero host RAM while
 * remaining resumable on demand by their hub.
 */
export function createWorkerAutoArchive(options: WorkerAutoArchiveOptions): WorkerAutoArchiveController {
    const acceptedGraceMs = options.acceptedGraceMs ?? readEnvMs('LMC_WORKER_ARCHIVE_GRACE_MS', DEFAULT_WORKER_ACCEPTED_ARCHIVE_GRACE_MS);
    const reportIdleMs = options.reportIdleMs ?? readEnvMs('LMC_WORKER_IDLE_ARCHIVE_MS', DEFAULT_WORKER_REPORT_IDLE_ARCHIVE_MS);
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

    let stopped = false;
    let archiving = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let currentKind: 'accepted' | 'report-idle' | null = null;
    let currentDeadline = 0;

    const clearTimer = () => {
        if (timer) {
            clearTimeout(timer);
            timer = null;
        }
        currentKind = null;
        currentDeadline = 0;
    };

    const executeArchive = async (kind: 'accepted' | 'report-idle') => {
        clearTimer();
        if (stopped || archiving) return;
        const metadata = options.session.getMetadata();
        if (metadata?.orchestration?.role !== 'worker') return;
        if (options.isBusy?.()) {
            logger.debug(`[worker-auto-archive] Skipping ${kind} archive for ${options.session.sessionId}: worker is busy`);
            return;
        }
        if (hasInFlightBoardTask(metadata)) {
            logger.debug(`[worker-auto-archive] Skipping ${kind} archive for ${options.session.sessionId}: dispatched task on board`);
            return;
        }
        archiving = true;
        const reason = kind === 'accepted'
            ? 'Auto-archived after task accepted'
            : 'Auto-archived after post-report idle';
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
        // Never replace an already-sooner archive timer (e.g. accepted 45s beats report-idle 180s).
        if (timer && currentDeadline > 0 && currentDeadline <= deadline) return;
        clearTimer();
        currentKind = kind;
        currentDeadline = deadline;
        timer = setTimeout(() => {
            void executeArchive(kind);
        }, Math.max(0, delayMs));
        timer.unref?.();
    };

    return {
        scheduleAfterAccepted: () => arm('accepted', acceptedGraceMs),
        scheduleAfterReportDone: () => arm('report-idle', reportIdleMs),
        cancel: (reason?: string) => {
            if (timer) {
                logger.debug(`[worker-auto-archive] Cancelled pending ${currentKind} archive for ${options.session.sessionId}${reason ? ` (${reason})` : ''}`);
                clearTimer();
            }
        },
        stop: () => {
            stopped = true;
            clearTimer();
        },
        pendingKind: () => currentKind,
    };
}
