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

/** Every queued entry, including a person's own typed prompt (`me`). */
export type QueueEntryKind = 'me' | QueuePreviewKind;

export interface QueueEntryDescription {
    kind: QueueEntryKind;
    /** The sender's role, from `【编码】title` or `[coding] title`; null when there is none. */
    duty: string | null;
    /** What the row says first: the task or session title, or the prompt itself for `me`. */
    title: string;
    /** Host and engine from the routing header, for a tooltip or accessibility label. */
    sourceDetail: string | null;
}

const DUTY_PREFIX = /^\s*(?:【([^】]{1,24})】|\[([^\]]{1,24})\])\s*(.*)$/s;

/** `【编码】Yulor` → duty `编码`, title `Yulor`. A bare title has no duty. */
export function splitDutyTitle(from: string | null | undefined): { duty: string | null; title: string } {
    const clean = (from ?? '').trim();
    const match = DUTY_PREFIX.exec(clean);
    if (!match) return { duty: null, title: clean };
    const duty = (match[1] ?? match[2] ?? '').trim();
    const title = (match[3] ?? '').trim();
    return { duty: duty || null, title: title || duty };
}

const SOURCE_HEADERS: Array<[QueuePreviewKind, RegExp]> = [
    ['workerReport', /^\[from your worker\s*·\s*([^\]\n]*)/],
    ['hubTask', /^\[from your hub\s*·\s*([^\]\n]*)/],
    ['agentMail', /^\[agent mail from\s+([^\]\n]*)/],
    ['handoff', /^\[handoff from\s+([^\]\n]*)/],
];

/** Host and engine (the parts before the title) of a mail header, when the header names them. */
function sourceDetailOf(kind: QueuePreviewKind, text: string): string | null {
    for (const [headerKind, pattern] of SOURCE_HEADERS) {
        if (headerKind !== kind) continue;
        const match = pattern.exec(text.trimStart());
        if (!match) return null;
        const parts = match[1].replace(/…$/, '').split('·').map((part) => part.trim()).filter(Boolean);
        return parts.length >= 3 ? parts.slice(0, 2).join(' · ') : null;
    }
    return null;
}

/**
 * The structured form of a queued entry: its kind, the sender's duty, a short
 * title without the routing header, and the host/engine for a tooltip.
 * `copyText` (the full text) wins for routines, which the preview may hide
 * inside another envelope; anything unrecognised is the person's own prompt.
 */
export function describeQueueEntry(preview: string | null | undefined, copyText?: string | null): QueueEntryDescription {
    const full = parseQueuePreview(copyText);
    const parsed = full?.kind === 'routine' ? full : (parseQueuePreview(preview) ?? full);
    if (!parsed) {
        return { kind: 'me', duty: null, title: (preview ?? copyText ?? '').trim(), sourceDetail: null };
    }
    const { duty, title } = splitDutyTitle(parsed.from);
    const source = parsed.kind === 'routine' ? null : (sourceDetailOf(parsed.kind, preview ?? '') ?? sourceDetailOf(parsed.kind, copyText ?? ''));
    return { kind: parsed.kind, duty: parsed.kind === 'routine' ? null : duty, title: parsed.kind === 'routine' ? parsed.from : title, sourceDetail: source };
}

/** Entries written by another session (mail, handoffs, orchestration), not by the person. */
export function isInterSessionQueueKind(kind: QueueEntryKind): boolean {
    return kind === 'workerReport' || kind === 'hubTask' || kind === 'agentMail' || kind === 'handoff';
}
