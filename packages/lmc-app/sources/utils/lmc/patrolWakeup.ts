/**
 * A prompt nobody typed: a routine or a mission woke the chat with it. The transcript draws it as a
 * line that says so, not as the user's own words. It stays a user message everywhere else, so turns,
 * copying and input prediction keep their boundaries.
 */
import type { UserTextMessage } from '@/sync/typesMessage';

export interface PatrolWakeup {
    kind: 'routine' | 'autopilot';
    /** Empty when the message does not say. */
    title: string;
    prompt: string;
}

const ROUTINE_NAMES = '定时巡检|Scheduled Routine|scheduled routine';
const NAMES = `${ROUTINE_NAMES}|Autopilot`;
const HEADER = new RegExp(String.raw`^\[(${NAMES})\s*·\s*([^\]\n]+)\]`);
/** The header a runner writes has a line of its own. A person quoting one goes on behind it. */
const HEADER_LINE = new RegExp(String.raw`^\[(${NAMES})(?:\s*·\s*([^\n]+?))?\][ \t]*(?:\n|$)`);
const RELAY_NOTE = /^This scheduled routine was triggered on behalf of your user[^\n]*\n+/;

const kindOf = (name: string): PatrolWakeup['kind'] => (name === 'Autopilot' ? 'autopilot' : 'routine');

/** The prompt itself, without the header and the note a relaying host puts above it. */
function promptOf(text: string): string {
    let body = text.trim();
    for (let i = 0; i < 2; i++) {
        const header = HEADER_LINE.exec(body);
        if (!header) break;
        body = body.slice(header[0].length).trimStart().replace(RELAY_NOTE, '').trimStart();
    }
    return body;
}

/** The title may hold brackets of its own, so where the prompt behind it is known, that is what ends it. */
function headerOfDisplay(display: string, text: string): { name: string; title: string } | null {
    const loose = HEADER.exec(display);
    if (!loose) return null;
    const inner = (end: number) => display.slice(0, end).replace(new RegExp(String.raw`^\[(?:${NAMES})\s*·\s*`), '').trim();
    const suffix = `] ${text.trim()}`;
    if (text.trim() && display.endsWith(suffix)) return { name: loose[1], title: inner(display.length - suffix.length) };
    if (display.endsWith(']') && !display.includes('\n')) return { name: loose[1], title: inner(display.length - 1) };
    return { name: loose[1], title: loose[2].trim() };
}

export function resolvePatrolWakeup(message: Pick<UserTextMessage, 'text' | 'displayText' | 'meta'>): PatrolWakeup | null {
    const { meta } = message;
    const text = message.text.replace(/\r\n?/g, '\n');
    const display = (message.displayText ?? meta?.displayText ?? '').replace(/\r\n?/g, '\n').trim();
    const shown = headerOfDisplay(display, text);
    // An app stamps what a person sends from it. Without a routine's mark, such a text is theirs whatever it quotes.
    const raw = meta?.sentFrom ? null : HEADER_LINE.exec(text.trimStart());
    const marked = meta?.missionDispatch === true ? 'autopilot' : meta?.routineId?.trim() ? 'routine' : null;
    const name = shown?.name ?? raw?.[1];
    const kind = marked ?? (name ? kindOf(name) : null);
    if (!kind) return null;
    return { kind, title: shown?.title || raw?.[2]?.trim() || '', prompt: promptOf(text) || (shown ? '' : display) };
}

export function isPatrolWakeup(message: Pick<UserTextMessage, 'text' | 'displayText' | 'meta'>): boolean {
    return resolvePatrolWakeup(message) !== null;
}
