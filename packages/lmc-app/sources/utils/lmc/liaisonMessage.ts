/**
 * Pure parsers and selectors for in-chat Colleague AI Liaison (`team_liaison`).
 *
 * Turns synthetic `[colleague-liaison · ...]` prompts and `team_liaison` tool calls
 * into structured view models so everyday colleague queries, approvals, and replies
 * close directly inside the session transcript — keeping the out-of-chat Liaison tab
 * as a clean historical ledger and offline fallback.
 */
import type { LiaisonAnswerSource, LiaisonRequest, LiaisonRequestKind, LiaisonRequestStatus, LiaisonRouting } from '@/sync/apiLiaison';
import type { ToolCall, UserTextMessage } from '@/sync/typesMessage';
import { shortToolBaseName, unwrapMcpToolCall } from './orchestrationTools';
import { isHiddenSpecialistSession } from './specialistSessionVisibility';

const LIAISON_MCP_SERVERS = new Set(['lmc', 'happy', 'yulor']);

export type LiaisonTranscriptItem =
    | {
        kind: 'inbound';
        mode: 'readonly_query' | 'owner_approved';
        requestId: string;
        hop: number;
        colleague: string;
        subject: string;
        question: string;
        context: string | null;
    }
    | {
        kind: 'reply';
        outcome: 'answered' | 'declined' | 'expired';
        requestId: string;
        sourceLabel: string;
        colleague: string;
        subject: string;
        body: string;
    };

export interface LiaisonToolCallView {
    action: 'ask' | 'coordinate';
    kind: LiaisonRequestKind;
    subject: string;
    question: string;
    toAccountId: string | null;
    targetSessionId: string | null;
    requestId: string | null;
    toDisplayName: string | null;
    toDepartment: string | null;
    status: LiaisonRequestStatus | null;
    routing: LiaisonRouting | null;
    answer: string | null;
    answerSource: LiaisonAnswerSource | null;
    errorText: string | null;
}

export interface SessionPendingLiaison {
    request: LiaisonRequest;
    /** `exact` when the colleague targeted this session; `fallback` when untargeted or original target is offline. */
    match: 'exact' | 'fallback';
}

export type EligibleLiaisonSession = {
    id: string;
    active?: boolean;
    shared?: unknown;
    metadata?: {
        peerCollaborationIsolated?: boolean;
        peerCollaborationLocked?: boolean;
        isSideChat?: boolean;
        orchestration?: { role?: string } | null;
        specialist?: { specialistId?: string; runId?: string } | null;
    } | null;
};

const INBOUND_HEADER_RE = /^\[colleague-liaison\s*·\s*(readonly_query|owner-approved)\s*·\s*id=([^\s·\]]+)(?:\s*·\s*hop=(\d+))?\]\s*(?:\n|$)/;
const REPLY_HEADER_RE = /^\[colleague-liaison\s*·\s*(answered|declined|expired)\s*·\s*id=([^\s·\]]+)\s*·\s*([^\]]+?)\]\s*(?:\n|$)/;
const FENCE_RE = /<<<UNTRUSTED_COLLEAGUE_PAYLOAD_([a-f0-9]+)_BEGIN>>>\n([\s\S]*?)\n<<<UNTRUSTED_COLLEAGUE_PAYLOAD_\1_END>>>/;

function extractFencedPayload(text: string): string | null {
    const match = FENCE_RE.exec(text);
    return match ? match[2].trim() : null;
}

function parseLabeledBlock(payload: string, personKey: 'From colleague' | 'Colleague'): {
    colleague: string;
    subject: string;
    body: string;
} {
    const lines = payload.replace(/\r\n?/g, '\n').split('\n');
    let colleague = '';
    let subject = '';
    let idx = 0;
    const personPrefix = `${personKey}:`;
    while (idx < lines.length) {
        const line = lines[idx];
        if (!colleague && line.startsWith(personPrefix)) {
            colleague = line.slice(personPrefix.length).trim();
            idx += 1;
            continue;
        }
        if (!subject && line.startsWith('Subject:')) {
            subject = line.slice('Subject:'.length).trim();
            idx += 1;
            continue;
        }
        if (line.trim() === '' && (colleague || subject)) {
            idx += 1;
            break;
        }
        break;
    }
    const body = lines.slice(idx).join('\n').trim();
    return { colleague, subject, body };
}

function splitQuestionAndContext(body: string): { question: string; context: string | null } {
    const normalized = body.replace(/^Question:\s*\n?/i, '').trim();
    const ctxIdx = normalized.search(/\n\nContext:\s*\n/i);
    if (ctxIdx < 0) return { question: normalized, context: null };
    const question = normalized.slice(0, ctxIdx).trim();
    const context = normalized.slice(ctxIdx).replace(/^\n\nContext:\s*\n/i, '').trim() || null;
    return { question, context };
}

/**
 * Recognizes CLI-injected `[colleague-liaison · ...]` transcript deliveries.
 * Never matches human-authored messages stamped with `meta.sentFrom`.
 */
export function parseLiaisonTranscriptMessage(
    message: Pick<UserTextMessage, 'text' | 'displayText' | 'meta'>,
): LiaisonTranscriptItem | null {
    if (message.meta?.sentFrom) return null;
    const raw = (message.text ?? '').replace(/\r\n?/g, '\n').trimStart();
    if (!raw.startsWith('[colleague-liaison')) return null;

    const inbound = INBOUND_HEADER_RE.exec(raw);
    if (inbound) {
        const payload = extractFencedPayload(raw);
        if (!payload) return null;
        const { colleague, subject, body } = parseLabeledBlock(payload, 'From colleague');
        const { question, context } = splitQuestionAndContext(body);
        if (!subject && !question) return null;
        return {
            kind: 'inbound',
            mode: inbound[1] === 'readonly_query' ? 'readonly_query' : 'owner_approved',
            requestId: inbound[2].trim(),
            hop: Number.parseInt(inbound[3] ?? '0', 10) || 0,
            colleague,
            subject,
            question,
            context,
        };
    }

    const reply = REPLY_HEADER_RE.exec(raw);
    if (reply) {
        const payload = extractFencedPayload(raw);
        if (!payload) return null;
        const { colleague, subject, body } = parseLabeledBlock(payload, 'Colleague');
        if (!subject && !body) return null;
        return {
            kind: 'reply',
            outcome: reply[1] as 'answered' | 'declined' | 'expired',
            requestId: reply[2].trim(),
            sourceLabel: reply[3].trim(),
            colleague,
            subject,
            body,
        };
    }

    return null;
}

export function isLiaisonTranscriptMessage(
    message: Pick<UserTextMessage, 'text' | 'displayText' | 'meta'>,
): boolean {
    return parseLiaisonTranscriptMessage(message) !== null;
}

function readString(value: unknown): string {
    if (typeof value !== 'string') return '';
    const trimmed = value.trim();
    if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
        try {
            const parsed = JSON.parse(trimmed);
            if (typeof parsed === 'string') return parsed.trim();
        } catch {
            // Keep original trimmed value.
        }
    }
    return trimmed;
}

function parseJsonResult(result: unknown): { data: Record<string, unknown> | null; errorText: string | null } {
    if (result == null) return { data: null, errorText: null };
    if (Array.isArray(result)) return parseJsonResult({ content: result });
    if (typeof result === 'object') {
        const rec = result as Record<string, unknown>;
        if (Array.isArray(rec.content)) {
            const textPart = rec.content.find(
                (item) => item && typeof item === 'object' && typeof (item as { text?: unknown }).text === 'string',
            ) as { text: string } | undefined;
            if (textPart) {
                const inner = parseJsonResult(textPart.text);
                if (rec.isError === true && !inner.errorText) {
                    return { data: null, errorText: textPart.text.trim() };
                }
                return inner;
            }
        }
        if (typeof rec.text === 'string') {
            const inner = parseJsonResult(rec.text);
            if (rec.isError === true && !inner.errorText) {
                return { data: null, errorText: rec.text.trim() };
            }
            return inner;
        }
        return { data: rec, errorText: null };
    }
    if (typeof result === 'string') {
        const trimmed = result.trim();
        if (!trimmed) return { data: null, errorText: null };
        if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
            try {
                const parsed = JSON.parse(trimmed);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
                    return { data: parsed as Record<string, unknown>, errorText: null };
                }
            } catch {
                // Fall through to plain text error check.
            }
        }
        if (!/\b(?:no|0|zero)\s+errors?\b/i.test(trimmed) && /\b(?:failed|unavailable|requires|unsupported|error)\b/i.test(trimmed)) {
            return { data: null, errorText: trimmed };
        }
    }
    return { data: null, errorText: null };
}

/**
 * Extracts a structured view model for `team_liaison(action="ask" | "coordinate")` tool calls
 * across Claude, Codex, and Antigravity (`call_mcp_tool`).
 */
export function parseLiaisonToolCall(
    tool: Pick<ToolCall, 'name' | 'input' | 'state' | 'result'>,
): LiaisonToolCallView | null {
    const unwrapped = unwrapMcpToolCall(tool.name, tool.input);
    if (unwrapped.serverName && !LIAISON_MCP_SERVERS.has(unwrapped.serverName.toLowerCase())) {
        return null;
    }
    if (shortToolBaseName(unwrapped.name) !== 'team_liaison') return null;
    const args = unwrapped.input;
    if (!args) return null;

    const action = readString(args.action).toLowerCase();
    if (action !== 'ask' && action !== 'coordinate') return null;

    const subject = readString(args.subject);
    const question = readString(args.question);
    const toAccountId = readString(args.to_account_id ?? args.toAccountId) || null;
    const targetSessionId = readString(args.target_session_id ?? args.targetSessionId) || null;

    const { data, errorText } = parseJsonResult(tool.result);
    const req = (data?.request && typeof data.request === 'object' && !Array.isArray(data.request))
        ? data.request as Record<string, unknown>
        : null;
    const routing = typeof data?.routing === 'string' ? data.routing as LiaisonRouting : null;

    return {
        action,
        kind: action === 'coordinate' ? 'coordinate' : 'readonly_query',
        subject,
        question,
        toAccountId,
        targetSessionId,
        requestId: req && typeof req.id === 'string' ? req.id : null,
        toDisplayName: req && typeof req.toDisplayName === 'string' ? req.toDisplayName : null,
        toDepartment: req && typeof req.toDepartment === 'string' ? req.toDepartment : null,
        status: req && typeof req.status === 'string' ? req.status as LiaisonRequestStatus : null,
        routing,
        answer: req && typeof req.answer === 'string' ? req.answer : null,
        answerSource: req && typeof req.answerSource === 'string' ? req.answerSource as LiaisonAnswerSource : null,
        errorText: tool.state === 'error'
            ? (errorText || (typeof tool.result === 'string' ? tool.result.trim() : null))
            : errorText,
    };
}

/** True when a session is an active, own, unlocked, non-isolated interactive chat eligible to answer colleague liaison. */
export function isEligibleLiaisonSession(
    session: EligibleLiaisonSession | null | undefined,
    lockedSessionIds: readonly string[],
): boolean {
    if (!session || session.active !== true || session.shared) return false;
    if (lockedSessionIds.includes(session.id)) return false;
    const meta = session.metadata;
    if (!meta) return true;
    return meta.peerCollaborationIsolated !== true
        && meta.peerCollaborationLocked !== true
        && meta.isSideChat !== true
        && meta.orchestration?.role !== 'worker'
        && !isHiddenSpecialistSession(session);
}

/**
 * Selects pending `awaiting_owner_approval` requests that should appear inline inside `session`.
 * - Exact match: `request.targetSessionId === session.id`.
 * - Fallback match: `request.targetSessionId` is unset or no longer an eligible active session,
 *   so the owner can resolve it right from whichever open session they are currently using.
 */
export function selectPendingLiaisonsForSession(input: {
    incoming: readonly LiaisonRequest[];
    session: EligibleLiaisonSession | null | undefined;
    allSessions?: readonly EligibleLiaisonSession[];
    lockedSessionIds: readonly string[];
}): SessionPendingLiaison[] {
    const { incoming, session, allSessions = [], lockedSessionIds } = input;
    if (!session || !isEligibleLiaisonSession(session, lockedSessionIds)) return [];

    const eligibleById = new Set<string>([session.id]);
    for (const candidate of allSessions) {
        if (isEligibleLiaisonSession(candidate, lockedSessionIds)) {
            eligibleById.add(candidate.id);
        }
    }

    const matched: SessionPendingLiaison[] = [];
    for (const req of incoming) {
        if (req.status !== 'awaiting_owner_approval') continue;
        if (req.targetSessionId === session.id) {
            matched.push({ request: req, match: 'exact' });
        } else if (!req.targetSessionId || !eligibleById.has(req.targetSessionId)) {
            matched.push({ request: req, match: 'fallback' });
        }
    }
    // Exact session matches first, then newest first.
    return matched.sort((a, b) =>
        Number(b.match === 'exact') - Number(a.match === 'exact')
        || b.request.createdAt - a.request.createdAt,
    );
}
