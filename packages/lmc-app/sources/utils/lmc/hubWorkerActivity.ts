import type { Session } from '@/sync/storageTypes';
import type { SessionLifecycle } from '@/sync/sessionLifecycle';
import { isSessionArchived } from '@/sync/sessionArchive';
import type { TurnElapsed } from '@/utils/turnElapsed';

const DISPATCH_GRACE_MS = 10 * 60_000;
const HUB_TO_WORKER_HANDOFF_GRACE_MS = 120_000;
/** The board stamp can land just after the worker's turn began, or on another host's clock. */
const DISPATCH_CLOCK_SKEW_MS = 10_000;

const validTimestamp = (n: unknown): n is number =>
    typeof n === 'number' && Number.isFinite(n) && n > 0;

export interface WorkingHubWorker {
    sessionId: string;
    session: Session | null;
    startedAt: number | null;
}

export function isHubWorkerWorking(
    session: Pick<Session, 'thinking' | 'presence'> | undefined,
    latestTask: { state?: string; updatedAt: number } | undefined,
    archived: boolean,
    now: number = Date.now(),
): boolean {
    return !archived && (
        Boolean(session?.thinking)
        || (
            latestTask?.state === 'dispatched'
            && now - latestTask.updatedAt < DISPATCH_GRACE_MS
            && session?.presence === 'online'
        )
    );
}

export function findWorkingHubWorkers(
    hub: Session | null | undefined,
    sessions: readonly Session[] | ReadonlyMap<string, Session>,
    now: number = Date.now(),
): WorkingHubWorker[] {
    if (!hub) return [];
    const orchestration = hub.metadata?.orchestration;
    if (orchestration?.role !== 'hub' || !orchestration.workers.length) {
        return [];
    }
    const byId: ReadonlyMap<string, Session> = Array.isArray(sessions)
        ? new Map(sessions.map((s) => [s.id, s]))
        : (sessions as ReadonlyMap<string, Session>);
    const board = orchestration.board ?? [];
    const working: WorkingHubWorker[] = [];

    for (const binding of orchestration.workers) {
        const worker = byId.get(binding.sessionId);
        let latestTask: { state?: string; updatedAt: number } | undefined;
        for (const entry of board) {
            if (entry.counterpart !== binding.sessionId) continue;
            if (!latestTask || entry.updatedAt > latestTask.updatedAt) {
                latestTask = entry;
            }
        }

        // For an inbound shared Hub session, bound worker sessions may not be separately
        // shared to the viewer. When the Hub itself is online and has a freshly dispatched
        // board task for that worker, still surface the active delegated state.
        if (!worker) {
            if (
                hub.shared
                && hub.active
                && hub.presence === 'online'
                && latestTask?.state === 'dispatched'
                && now - latestTask.updatedAt < DISPATCH_GRACE_MS
            ) {
                working.push({
                    sessionId: binding.sessionId,
                    session: null,
                    startedAt: validTimestamp(latestTask.updatedAt) ? latestTask.updatedAt : null,
                });
            }
            continue;
        }

        const archived = isSessionArchived(worker) || !worker.active;
        if (archived) continue;

        if (!isHubWorkerWorking(worker, latestTask, false, now)) continue;

        // A reused worker still carries its previous turn's lifecycle until the new
        // turn starts, so only a running turn that belongs to this task may time it.
        const dispatchStart = latestTask?.state === 'dispatched' && validTimestamp(latestTask.updatedAt)
            ? latestTask.updatedAt
            : null;
        const timing = worker.turnLifecycle?.timing;
        const lifecycleStart = timing?.status === 'running'
            && timing.endedAt === null
            && validTimestamp(timing.startedAt)
            && (dispatchStart === null || timing.startedAt >= dispatchStart - DISPATCH_CLOCK_SKEW_MS)
            ? timing.startedAt
            : null;
        const startedAt = lifecycleStart
            ?? dispatchStart
            ?? (worker.thinking && validTimestamp(worker.thinkingAt) ? worker.thinkingAt : null);

        working.push({
            sessionId: worker.id,
            session: worker,
            startedAt,
        });
    }

    return working;
}

export function collectWorkingHubIds(
    sessions: readonly Session[],
    now: number = Date.now(),
): Set<string> {
    const byId = new Map<string, Session>(sessions.map((s) => [s.id, s]));
    const workingHubIds = new Set<string>();
    for (const session of sessions) {
        if (session.metadata?.orchestration?.role !== 'hub') continue;
        if (isSessionArchived(session) || !session.active) continue;
        if (findWorkingHubWorkers(session, byId, now).length > 0) {
            workingHubIds.add(session.id);
        }
    }
    return workingHubIds;
}

export function resolveHubTurnElapsed(
    baseElapsed: TurnElapsed | null,
    hubLifecycle: SessionLifecycle | undefined,
    workingWorkers: readonly Pick<WorkingHubWorker, 'startedAt'>[],
): TurnElapsed | null {
    if (workingWorkers.length === 0) return baseElapsed;
    if (baseElapsed?.status === 'running' && baseElapsed.endedAt === null) {
        return baseElapsed;
    }

    const workerStarts = workingWorkers
        .map((w) => w.startedAt)
        .filter(validTimestamp);
    const earliestWorkerStart = workerStarts.length > 0 ? Math.min(...workerStarts) : null;
    const hubTiming = hubLifecycle?.timing;

    let startedAt: number | null = earliestWorkerStart;
    if (hubTiming && validTimestamp(hubTiming.startedAt)) {
        const continuousWithHub = earliestWorkerStart === null
            || (
                hubTiming.startedAt <= earliestWorkerStart
                && (
                    !validTimestamp(hubTiming.endedAt)
                    || earliestWorkerStart - hubTiming.endedAt <= HUB_TO_WORKER_HANDOFF_GRACE_MS
                )
            );
        if (continuousWithHub) {
            startedAt = hubTiming.startedAt;
        }
    }

    if (startedAt === null && baseElapsed && validTimestamp(baseElapsed.startedAt)) {
        startedAt = baseElapsed.startedAt;
    }

    return {
        startedAt,
        endedAt: null,
        approximate: startedAt === null,
        status: 'running',
    };
}
