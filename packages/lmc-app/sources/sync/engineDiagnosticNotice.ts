import type { EngineDiagnostics } from 'lmc-wire';

/** Session-only notice; this never changes a list's status/icon contract. */
export function engineDiagnosticNotice(diagnostics: EngineDiagnostics | null | undefined, now: number) {
    if (!diagnostics?.delivery && !diagnostics?.noProgress && !diagnostics?.nativeExit) return null;
    const noProgress = diagnostics.noProgress;
    const delivery = diagnostics.delivery;
    const systemPrompt = [noProgress?.systemPrompt, delivery?.systemPrompt]
        .filter(value => value !== undefined).sort((a, b) => b!.checkedAt - a!.checkedAt)[0]!;
    return { delivery, noProgress, nativeExit: diagnostics.nativeExit,
        minutes: noProgress ? Math.max(0, Math.floor((now - noProgress.since) / 60_000)) : undefined,
        systemPrompt };
}

export type RunningTool = { name: string; label: string; since: number; kind: 'approval' | 'waiting' | 'tool' };
type ToolBlock = {
    kind: string; createdAt: number; serverSeq?: number; event?: { type: string };
    tool?: { name: string; state: string; startedAt: number | null; createdAt: number };
};
/** Where the current turn began, when the engine said so. */
export type TurnStart = { startedAt?: number | null; startSeq?: number | null };

/** The engine stamps a turn and its first call separately. */
const TURN_START_SLACK_MS = 2000;

function describeTool(name: string, since: number): RunningTool {
    const label = name.startsWith('mcp__') ? name.split('__').slice(2).join('__') || name : name;
    const kind = /computer/i.test(name) && /^request_(access|full_control)$/.test(label) ? 'approval'
        : /^(await_|wait_for_)|_wait$/.test(label) ? 'waiting' : 'tool';
    return { name, since, label, kind };
}

/**
 * Every tool call the engine is inside right now, newest first.
 *
 * What bounds "now" is the turn, not how recently the call was made: an engine
 * starts a long command and goes on talking, and the command is still running.
 * A call left "running" by an earlier turn is not. Without the engine's own
 * turn start, the last prompt or finished turn in the transcript is the line.
 */
export function currentRunningTools(messages: readonly ToolBlock[] | null | undefined, turn?: TurnStart | null): RunningTool[] {
    const list = messages ?? [];
    const { startSeq, startedAt } = turn ?? {};
    let boundary = -Infinity;
    if (startSeq == null && startedAt == null) {
        for (const message of list) {
            const endsTurn = message.kind === 'user-text' || (message.kind === 'agent-event' && message.event?.type === 'ready');
            if (endsTurn && message.createdAt > boundary) boundary = message.createdAt;
        }
    }
    const inTurn = (message: ToolBlock) => {
        if (startSeq != null && message.serverSeq != null) return message.serverSeq >= startSeq;
        if (startedAt != null) return message.createdAt >= startedAt - TURN_START_SLACK_MS;
        return message.createdAt >= boundary;
    };
    return list
        .filter((message) => message.kind === 'tool-call' && message.tool?.state === 'running' && inTurn(message))
        .map((message) => describeTool(message.tool!.name, message.tool!.startedAt ?? message.tool!.createdAt ?? message.createdAt))
        .sort((a, b) => b.since - a.since);
}

/** The most recent of the calls running now, named the way a person would say it. */
export function latestRunningTool(messages: readonly ToolBlock[] | null | undefined, turn?: TurnStart | null): RunningTool | null {
    return currentRunningTools(messages, turn)[0] ?? null;
}

export type QuietKind = 'approval' | 'waiting' | 'tool' | 'helpers' | 'silent';
/** What a quiet stretch most likely is. Waiting on a person's approval is said
 * at once; the rest only after the runner reported the stretch. */
export function quietStretch(noProgress: NonNullable<EngineDiagnostics['noProgress']> | undefined, running: RunningTool | null, now: number):
    { kind: QuietKind; minutes: number; tool?: string; helpers: number } | null {
    const helpers = noProgress?.toolProcesses.status === 'alive' ? noProgress.toolProcesses.liveCount ?? 0 : 0;
    if (running?.kind === 'approval' && now - running.since >= 4000) {
        return { kind: 'approval', minutes: Math.max(0, Math.floor((now - running.since) / 60_000)), tool: running.label, helpers };
    }
    if (!noProgress) return null;
    const minutes = Math.max(0, Math.floor((now - noProgress.since) / 60_000));
    if (running) return { kind: running.kind, minutes, tool: running.label, helpers };
    return { kind: noProgress.toolProcesses.status === 'none' ? 'silent' : 'helpers', minutes, helpers };
}
