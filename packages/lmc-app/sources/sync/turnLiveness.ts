import type { EngineDiagnostics } from 'lmc-wire';
import { currentRunningTools, type TurnStart } from './engineDiagnosticNotice';
import type { SessionLifecycle } from './sessionLifecycle';

/** A heartbeat arrives every two seconds; this many missed is not jitter. */
export const HEARTBEAT_STALE_MS = 30_000;

export type TurnStage =
    | 'thinking' | 'tool' | 'tools' | 'waiting-result' | 'workers' | 'helpers'
    | 'retrying' | 'quiet' | 'waiting-you' | 'disconnected';

export type TurnLiveness = {
    stage: TurnStage;
    /** A tool's name, or the upstream's own words about the retry. */
    detail: string | null;
    count: number;
    /** What the timer counts from; null shows no timer. */
    since: number | null;
    /** Motion is a claim that the turn is alive. Without evidence it stops. */
    animate: boolean;
    /** Nothing at all was seen running for a long while: offer to stop. */
    canStop: boolean;
};

/** The engine's own start of the turn in progress, or the end of the last one. */
export function turnStartOf(lifecycle: SessionLifecycle | undefined): TurnStart | null {
    const timing = lifecycle?.timing;
    if (!timing) return null;
    if (timing.status === 'running' && timing.endedAt === null) {
        return { startedAt: timing.startedAt, startSeq: timing.startSeq };
    }
    // Thinking again with no new start reported: an autonomous turn. Whatever
    // ran before the last turn ended is over.
    return timing.endedAt === null ? null : { startedAt: timing.endedAt };
}

/**
 * What the turn is doing, in one answer. Null the moment it stops thinking.
 *
 * Observations only: silence is called silence, never "stuck", and not even
 * that while a tool, a helper process or a worker is known to be running.
 */
export function resolveTurnLiveness(input: {
    session: { thinking: boolean; active: boolean; shared?: boolean; turnLifecycle?: SessionLifecycle };
    messages: Parameters<typeof currentRunningTools>[0];
    noProgress?: EngineDiagnostics['noProgress'];
    workers: readonly { startedAt: number | null }[];
    /** A permission request or question is open. */
    waitingForUser: boolean;
    connected: boolean;
    /** When this device last heard a heartbeat; undefined when it has heard none. */
    lastHeartbeatAt?: number;
    now: number;
}): TurnLiveness | null {
    const { session, noProgress, workers, now } = input;
    if (!session.thinking) return null;
    const base = { detail: null, count: 0, since: null, animate: true, canStop: false };
    if (!input.connected || !session.active) return { ...base, stage: 'disconnected', animate: false };

    // A shared session's heartbeats are relayed only when its state changes, so
    // their absence says nothing about it.
    const stale = !session.shared && input.lastHeartbeatAt !== undefined && now - input.lastHeartbeatAt > HEARTBEAT_STALE_MS;
    const live = { ...base, animate: !stale };

    const turn = turnStartOf(session.turnLifecycle);
    const tools = currentRunningTools(input.messages, turn);
    const newest = tools[0];
    const toolsSince = tools.length > 0 ? Math.min(...tools.map((tool) => tool.since)) : null;
    if (input.waitingForUser || newest?.kind === 'approval') return { ...live, stage: 'waiting-you', since: newest?.since ?? null };

    // A hub waiting on its workers is inside a waiting tool; the workers are the news.
    if (workers.length > 0 && (!newest || newest.kind === 'waiting')) {
        const starts = workers.map((worker) => worker.startedAt).filter((at): at is number => at !== null);
        return { ...live, stage: 'workers', count: workers.length, since: starts.length > 0 ? Math.min(...starts) : toolsSince };
    }
    if (tools.length > 1) return { ...live, stage: 'tools', count: tools.length, since: toolsSince };
    if (newest) return { ...live, stage: newest.kind === 'waiting' ? 'waiting-result' : 'tool', detail: newest.label, count: 1, since: toolsSince };

    if (noProgress) {
        const retry = noProgress.upstreamRetrySummary?.trim();
        if (retry) return { ...live, stage: 'retrying', detail: retry, since: noProgress.since };
        const { status, liveCount = 0 } = noProgress.toolProcesses;
        if (status === 'alive' && liveCount > 0) return { ...live, stage: 'helpers', count: liveCount, since: noProgress.since };
        return { ...live, stage: 'quiet', since: noProgress.since, canStop: status !== 'alive' };
    }

    let lastOutputAt: number | null = null;
    for (const message of input.messages ?? []) {
        if (lastOutputAt === null || message.createdAt > lastOutputAt) lastOutputAt = message.createdAt;
    }
    const startedAt = turn?.startedAt ?? null;
    return { ...live, stage: 'thinking', since: lastOutputAt === null ? startedAt : Math.max(lastOutputAt, startedAt ?? 0) };
}
