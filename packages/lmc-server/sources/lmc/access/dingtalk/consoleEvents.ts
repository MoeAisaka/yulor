import { extractAgentTurnProgress } from './botBridge';

function object(value: unknown): Record<string, unknown> {
    return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

type ConsoleEventKind = 'permission' | 'question' | 'done';

export function consoleTurnEligible(metadata: unknown, kind: ConsoleEventKind, specialist = false) {
    if (!metadata || typeof metadata !== 'object') return false;
    const meta = object(metadata);
    const orchestration = object(meta.orchestration);
    if (orchestration.role === 'worker' || object(meta.dingtalkBot).mode === 'group'
        || meta.routineId || meta.missionId || meta.missionGated === true) return false;
    return specialist || kind !== 'done' || !Array.isArray(orchestration.board)
        || !orchestration.board.some(entry => object(entry).state === 'dispatched');
}

export function consoleNotificationRoute(tag: string, metadata: unknown, kind: ConsoleEventKind, dmOrigin: boolean) {
    if (/^(?:specialist-worker|closed-worker|worker|routine|mission|group|dingtalk_group)(?:[:_-]|$)/.test(tag)
        // Specialist leads have a transactional child guard and retry queue.
        || !consoleTurnEligible(metadata, kind, tag.startsWith('specialist:'))) return 'silent';
    if (tag.startsWith('specialist:')) return kind === 'done' ? 'settle' : 'approvers';
    if (kind === 'done' && dmOrigin) return 'console-dm';
    return 'session-event';
}

/** Newest first. Never forward tool output, thinking, or progress preceding the last tool. */
export function lastConsoleReply(messages: Iterable<{ seq: number; record: unknown }>) {
    let summary = '';
    for (const { seq, record } of messages) {
        const row = object(record);
        if (row.role === 'user') {
            const text = object(row.content).text;
            const wake = typeof text === 'string' && (/^\[from your worker · [^\n]+\]/.test(text)
                || (object(row.meta).sentFrom === 'specialist' && /^\[from your specialist · [^\n]+ · (completed|cancelled|failed)\]/.test(text)));
            return summary ? { summary, seq, wake } : null;
        }
        if (summary) continue;
        const progress = extractAgentTurnProgress(record);
        if (progress.toolCalls && !progress.textAfterTool) return null;
        summary = progress.texts.at(-1)?.trim() ?? '';
    }
    return null;
}

// Track only live incidents. Recovery closes the incident immediately, regardless of time of day.
export function incidentGate(now = Date.now) {
    const open = new Map<string, number>();
    return (key: string, recovered: boolean) => {
        if (recovered) return open.delete(key);
        const previous = open.get(key);
        const time = now();
        if (previous !== undefined && time - previous < 30 * 60_000) return false;
        open.delete(key);
        open.set(key, time);
        if (open.size > 4096) open.delete(open.keys().next().value!);
        return true;
    };
}
