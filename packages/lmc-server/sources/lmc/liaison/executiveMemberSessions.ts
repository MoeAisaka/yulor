import type { ExecutiveMemberSessionTurn } from './routes';
import { scrubLiaisonText } from './store';

const TURN_TEXT_CAP = 1_200;
const ADMIN_TURN_TEXT_CAP = 4_000;
const TRANSCRIPT_TOTAL_CHAR_CAP = 18_000;
const ADMIN_TRANSCRIPT_TOTAL_CHAR_CAP = 60_000;
const SYSTEM_FENCE_RE = /<(yulor-system|lounge-evidence)>[\s\S]*?<\/\1>\s*/gi;
const COMMENT_TAG_RE = /<!--\s*yulor-next:[\s\S]*?-->/gi;

export interface ExecutiveTranscriptCompactOptions {
    maxTotalChars?: number;
    turnTextCap?: number;
    /** Full admins can inspect raw troubleshooting paths & text without local-path redaction. */
    preserveRaw?: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function stripInjectedSystemBlocks(raw: string): string {
    return raw
        .replace(SYSTEM_FENCE_RE, '')
        .replace(COMMENT_TAG_RE, '')
        .replace(/\r\n?/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function capCleanRawText(raw: string, maxChars: number, allowNewlines = true): string {
    let text = raw.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f\ufeff]/g, '');
    if (!allowNewlines) text = text.replace(/[\n\t]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
    else text = text.replace(/\n{3,}/g, '\n\n').trim();
    const chars = Array.from(text);
    return chars.length <= maxChars ? text : `${chars.slice(0, Math.max(1, maxChars - 1)).join('')}…`;
}

/**
 * Scrubs secrets/tokens/paths FIRST over the full text (before truncating to `maxChars`),
 * preventing a truncated closing quote from letting a JSON secret escape pattern matching.
 * When `preserveRaw` is true (full administrator troubleshooting), skips secret/path masking.
 */
function scrubAndCapText(raw: string, maxChars: number, allowNewlines = true, preserveRaw = false): string {
    return preserveRaw ? capCleanRawText(raw, maxChars, allowNewlines) : scrubLiaisonText(raw, maxChars, allowNewlines);
}

function sanitizeToolName(raw: unknown, preserveRaw = false): string | null {
    if (typeof raw !== 'string') return null;
    const scrubbed = preserveRaw ? capCleanRawText(raw, 80, false) : scrubLiaisonText(raw, 80, false);
    return scrubbed || null;
}

/**
 * Extracts a single compact, secret-scrubbed conversation turn from a decrypted Yulor
 * `SessionMessage.content` payload (supporting user messages, v2 session events across
 * Claude/Codex/Antigravity, and legacy Claude SDK output frames).
 */
export function extractExecutiveTurnFromMessage(
    seq: number,
    createdAt: number | null,
    body: unknown,
    opts?: { turnTextCap?: number; preserveRaw?: boolean },
): ExecutiveMemberSessionTurn | null {
    if (!isRecord(body)) return null;
    const turnTextCap = opts?.turnTextCap ?? (opts?.preserveRaw ? ADMIN_TURN_TEXT_CAP : TURN_TEXT_CAP);
    const preserveRaw = opts?.preserveRaw === true;
    const role = body.role;
    const content = body.content;

    if (role === 'user' && isRecord(content) && content.type === 'text' && typeof content.text === 'string') {
        const meta = isRecord(body.meta) ? body.meta : {};
        const display = typeof meta.displayText === 'string' ? meta.displayText.trim() : '';
        if (display.startsWith('[handoff from')) {
            const safe = scrubAndCapText(display, 240, false, preserveRaw);
            return safe ? { seq, role: 'note', createdAt, text: safe } : null;
        }
        if (content.text.startsWith('[engine switch requested]')) {
            return { seq, role: 'note', createdAt, text: '用户切换了 AI 引擎' };
        }
        const cleaned = stripInjectedSystemBlocks(content.text);
        if (!cleaned) return null;
        const safe = scrubAndCapText(cleaned, turnTextCap, true, preserveRaw);
        return safe ? { seq, role: 'user', createdAt, text: safe } : null;
    }

    if (role === 'session' && isRecord(content) && isRecord(content.ev)) {
        const ev = content.ev;
        const ts = typeof content.time === 'number' && Number.isFinite(content.time) ? content.time : createdAt;
        const who = content.role === 'user' ? 'user' : 'assistant';
        switch (ev.t) {
            case 'text': {
                if (ev.thinking === true || typeof ev.text !== 'string') return null;
                const cleaned = stripInjectedSystemBlocks(ev.text);
                if (!cleaned) return null;
                const safe = scrubAndCapText(cleaned, turnTextCap, true, preserveRaw);
                return safe ? { seq, role: who, createdAt: ts, text: safe } : null;
            }
            case 'tool-call-start': {
                const name = sanitizeToolName(ev.name, preserveRaw);
                if (!name) return null;
                return { seq, role: 'assistant', createdAt: ts, text: `[调用工具] ${name}`, tools: [name] };
            }
            case 'file': {
                const name = typeof ev.name === 'string' ? scrubAndCapText(ev.name, 120, false, preserveRaw) : '';
                if (!name) return null;
                return { seq, role: 'note', createdAt: ts, text: `[产出文件] ${name}` };
            }
            case 'service': {
                if (typeof ev.text !== 'string' || !ev.text.trim()) return null;
                const safe = scrubAndCapText(ev.text, 300, false, preserveRaw);
                return safe ? { seq, role: 'note', createdAt: ts, text: safe } : null;
            }
            default:
                return null;
        }
    }

    if (role === 'agent' && isRecord(content)) {
        if (content.type === 'output' && isRecord(content.data)) {
            const message = isRecord(content.data.message) ? content.data.message : null;
            const blocks = message && Array.isArray(message.content) ? message.content : null;
            if (!blocks) return null;
            const texts: string[] = [];
            const tools: string[] = [];
            for (const block of blocks) {
                if (!isRecord(block)) continue;
                if (block.type === 'text' && typeof block.text === 'string') {
                    const cleaned = stripInjectedSystemBlocks(block.text);
                    if (cleaned) texts.push(cleaned);
                } else if (block.type === 'tool_use') {
                    const name = sanitizeToolName(block.name, preserveRaw);
                    if (name && !tools.includes(name)) tools.push(name);
                }
            }
            if (texts.length === 0 && tools.length === 0) return null;
            const combined = texts.length > 0
                ? scrubAndCapText(texts.join('\n'), turnTextCap, true, preserveRaw)
                : `[调用工具] ${tools.join(', ')}`;
            if (!combined) return null;
            return {
                seq,
                role: 'assistant',
                createdAt,
                text: combined,
                ...(tools.length > 0 ? { tools } : {}),
            };
        }
        if (content.type === 'event' && isRecord(content.data) && content.data.type === 'message' && typeof content.data.message === 'string') {
            const safe = scrubAndCapText(content.data.message, 300, false, preserveRaw);
            if (!safe) return null;
            return { seq, role: 'note', createdAt, text: safe };
        }
    }

    return null;
}

/**
 * Compacts chronological turns (merging consecutive tool-only steps into a single assistant summary
 * and enforcing a strict total character budget from the newest end).
 * Reports `trimmedByBudget` so callers accurately combine budget truncation with DB pagination `hasMore`.
 */
export function compactExecutiveTranscriptTurns(
    entries: ReadonlyArray<{ seq: number; createdAt: number | null; body: unknown }>,
    maxOrOpts: number | ExecutiveTranscriptCompactOptions = TRANSCRIPT_TOTAL_CHAR_CAP,
): { turns: ExecutiveMemberSessionTurn[]; oldestSeq: number | null; trimmedByBudget: boolean } {
    const opts: ExecutiveTranscriptCompactOptions = typeof maxOrOpts === 'number' ? { maxTotalChars: maxOrOpts } : maxOrOpts;
    const preserveRaw = opts.preserveRaw === true;
    const maxTotalChars = opts.maxTotalChars ?? (preserveRaw ? ADMIN_TRANSCRIPT_TOTAL_CHAR_CAP : TRANSCRIPT_TOTAL_CHAR_CAP);
    const turnTextCap = opts.turnTextCap ?? (preserveRaw ? ADMIN_TURN_TEXT_CAP : TURN_TEXT_CAP);
    const ordered = [...entries].sort((a, b) => a.seq - b.seq);
    const extracted: ExecutiveMemberSessionTurn[] = [];
    for (const entry of ordered) {
        const turn = extractExecutiveTurnFromMessage(entry.seq, entry.createdAt, entry.body, { turnTextCap, preserveRaw });
        if (!turn) continue;
        const prev = extracted[extracted.length - 1];
        if (
            prev
            && prev.role === 'assistant'
            && turn.role === 'assistant'
            && prev.tools
            && turn.tools
            && prev.text.startsWith('[调用工具]')
            && turn.text.startsWith('[调用工具]')
        ) {
            const mergedTools = Array.from(new Set([...prev.tools, ...turn.tools])).slice(0, 12);
            prev.tools = mergedTools;
            prev.text = `[调用工具] ${mergedTools.join(', ')}`;
            continue;
        }
        extracted.push(turn);
    }

    let total = 0;
    let start = extracted.length;
    while (start > 0 && total + extracted[start - 1].text.length + 16 <= maxTotalChars) {
        start -= 1;
        total += extracted[start].text.length + 16;
    }
    const kept = extracted.slice(start);
    return {
        turns: kept,
        oldestSeq: kept.length > 0 ? kept[0].seq : (ordered.length > 0 ? ordered[0].seq : null),
        trimmedByBudget: start > 0,
    };
}
