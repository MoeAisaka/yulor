/**
 * How a waiting entry reads in the queue strip.
 *
 * A person's own prompt is shown as typed. Mail between sessions arrives with
 * a routing header written for the engine — `[from your worker · Mac · Codex ·
 * 【部署】site]` — which in a one-line strip is all anyone sees, cut off
 * mid-word. Name the kind of entry and who it is from instead.
 */
export type QueuePreviewKind = 'workerReport' | 'hubTask' | 'agentMail' | 'handoff' | 'routine';

export type QueuePreview = { kind: QueuePreviewKind; from: string } | null;

const ROUTINE_HEADERS: RegExp[] = [
    /^\[scheduled routine\s*·\s*([^\]]*)\]/,
    /^\[定时巡检\s*·\s*([^\]]*)\]/,
];

const ROUTINE_FALLBACK_IN_BODY = /\[定时巡检\s*·\s*([^\]]*)\]/;

const HEADERS: Array<[QueuePreviewKind, RegExp]> = [
    ['workerReport', /^\[from your worker\s*·\s*([^\]]*)\]/],
    ['hubTask', /^\[from your hub\s*·\s*([^\]]*)\]/],
    ['agentMail', /^\[agent mail from\s+([^\]]*)\]/],
    ['handoff', /^\[handoff from\s+([^\]]*)\]/],
];

export function parseQueuePreview(preview: string | null | undefined): QueuePreview {
    const text = (preview ?? '').trimStart();
    if (!text) return null;

    if (text === '[scheduled routine]' || text.startsWith('[scheduled routine]\n')) {
        const inlineRoutine = ROUTINE_FALLBACK_IN_BODY.exec(text);
        return { kind: 'routine', from: inlineRoutine?.[1]?.replace(/…$/, '').trim() ?? '' };
    }
    for (const pattern of ROUTINE_HEADERS) {
        const match = pattern.exec(text);
        if (match) {
            return { kind: 'routine', from: match[1].replace(/…$/, '').trim() };
        }
    }
    for (const pattern of ROUTINE_HEADERS) {
        const open = new RegExp(pattern.source.replace(/\\\]$/, '').replace(/\(\[\^\\\]\]\*\)$/, '(.*)$'));
        const match = open.exec(text);
        if (match) {
            return { kind: 'routine', from: match[1].replace(/…$/, '').trim() };
        }
    }

    for (const [kind, pattern] of HEADERS) {
        const match = pattern.exec(text);
        if (!match) continue;
        // Legacy remote-relayed routine mail from an older daemon carries [定时巡检 · <title>]
        // inside an [agent mail from ...] envelope; surface it as a routine instead of the relay session.
        if (kind === 'agentMail') {
            const routineBody = ROUTINE_FALLBACK_IN_BODY.exec(text.slice(match[0].length));
            if (routineBody) {
                return { kind: 'routine', from: routineBody[1].replace(/…$/, '').trim() };
            }
        }
        // `machine · engine · title`: the title says the most in the least room.
        const parts = match[1].split('·').map(part => part.trim()).filter(Boolean);
        return { kind, from: parts.length >= 3 ? parts.slice(2).join(' · ') : parts.join(' · ') };
    }
    // The strip truncates long headers before the closing bracket.
    for (const [kind, pattern] of HEADERS) {
        const open = new RegExp(pattern.source.replace(/\\\]$/, '').replace(/\(\[\^\\\]\]\*\)$/, '(.*)$'));
        const match = open.exec(text);
        if (!match) continue;
        const parts = match[1].replace(/…$/, '').split('·').map(part => part.trim()).filter(Boolean);
        return { kind, from: parts.length >= 3 ? parts.slice(2).join(' · ') : '' };
    }
    return null;
}
