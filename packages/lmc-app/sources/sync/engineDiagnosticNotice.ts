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
type ToolBlock = { kind: string; createdAt: number; tool?: { name: string; state: string; startedAt: number | null; createdAt: number } };

/** The tool call the engine is inside right now, named the way a person would
 * say it. A call left "running" in older history is not it: only calls from
 * the newest batch of engine output count. */
export function latestRunningTool(messages: readonly ToolBlock[] | null | undefined): RunningTool | null {
    let newest = -Infinity;
    for (const message of messages ?? []) {
        if ((message.kind === 'tool-call' || message.kind === 'agent-text') && message.createdAt > newest) newest = message.createdAt;
    }
    let found: { name: string; since: number } | null = null;
    for (const message of messages ?? []) {
        if (message.kind !== 'tool-call' || message.tool?.state !== 'running' || message.createdAt < newest - 2000) continue;
        const since = message.tool.startedAt ?? message.tool.createdAt ?? message.createdAt;
        if (!found || since > found.since) found = { name: message.tool.name, since };
    }
    if (!found) return null;
    const label = found.name.startsWith('mcp__') ? found.name.split('__').slice(2).join('__') || found.name : found.name;
    const kind = /computer/i.test(found.name) && /^request_(access|full_control)$/.test(label) ? 'approval'
        : /^(await_|wait_for_)|_wait$/.test(label) ? 'waiting' : 'tool';
    return { ...found, label, kind };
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
