/** What the Quick Ask card shows of a chat: questions, answers and one word on where it stands. */
import { stripInlineComposerPrediction } from 'lmc-wire';
import { isBlankUserText } from '@/components/parseLocalCommandMessage';
import type { QuickAskMcpHint } from '@/sync/apiBriefings';
import { isEngineSwitchRequest } from '@/sync/engineSwitchProgress';
import { isMailDelivery } from '@/sync/orchestrationTasks';
import { visibleTranscriptMessages } from '@/sync/queuedMessageVisibility';
import type { Message, ToolCallMessage } from '@/sync/typesMessage';
import { isAbortedByUserEventMessage } from '@/utils/stoppedByUserNotice';
import type { QuickAskTurn } from './loungeQuickAskStore';

/** An engine that has not picked a question up by now is worth a look in the full chat. */
export const QUICK_ASK_SLOW_MS = 60_000;
const SHOWN_ROWS = 60;

export type QuickAskRow = { id: string; kind: 'user' | 'answer'; text: string };
export type QuickAskStatus = 'attention' | 'thinking' | 'stuck' | 'done';

/**
 * What belongs to the question on the card, newest first like `messages`. A warm chat holds older
 * questions, and their history can arrive after this one was asked, so the question itself is the
 * mark; until it shows up, whatever was there before stays out. `whole` when nothing was cut.
 */
export function turnMessages(messages: Message[], turn: QuickAskTurn | null): { messages: Message[]; whole: boolean } {
    if (!turn) return { messages, whole: true };
    const ignored = new Set(turn.ignoredMessageIds);
    let at = messages.findIndex((message) => message.kind === 'user-text' && message.localId === turn.anchorId);
    if (at < 0 && turn.sentText !== null) {
        const sent = turn.sentText.trim();
        at = messages.findIndex((message) => message.kind === 'user-text' && !ignored.has(message.id) && message.createdAt >= turn.floorCreatedAt && message.text.trim() === sent);
    }
    if (at >= 0) return { messages: messages.slice(0, at + 1), whole: false };
    if (ignored.size === 0 && turn.floorCreatedAt === 0) return { messages, whole: true };
    return { messages: messages.filter((message) => !ignored.has(message.id) && message.createdAt >= turn.floorCreatedAt), whole: false };
}

/** Oldest first. `messages` comes newest first, as the store keeps it. */
export function quickAskRows(messages: Message[], displayQuestion: string, hasMoreOlder: boolean): QuickAskRow[] {
    const rows: QuickAskRow[] = [];
    let first = !hasMoreOlder;
    const visible = visibleTranscriptMessages(messages);
    for (let index = visible.length - 1; index >= 0; index -= 1) {
        const message = visible[index];
        if (message.kind === 'user-text') {
            if (isBlankUserText(message.text, message.displayText) || isMailDelivery(message.text) || isEngineSwitchRequest(message.text)) continue;
            // The first one was put together with reference material; the person asked something shorter.
            rows.push(first ? { id: 'asked', kind: 'user', text: displayQuestion } : { id: message.id, kind: 'user', text: message.displayText ?? message.text });
            first = false;
        } else if (message.kind === 'agent-text' && !message.isThinking && message.text.trim()) {
            const cleaned = stripInlineComposerPrediction(message.text);
            if (cleaned.trim()) rows.push({ id: message.id, kind: 'answer', text: cleaned });
        }
    }
    // Until the first message reaches the store, the question is already on the card.
    if (first && rows.every((row) => row.kind !== 'user')) rows.unshift({ id: 'asked', kind: 'user', text: displayQuestion });
    return rows.slice(-SHOWN_ROWS);
}

const endsTurn = (message: Message): boolean => message.kind === 'agent-event'
    && (message.event.type === 'ready' || message.event.type === 'limit-reached' || (message.event.type === 'message' && isAbortedByUserEventMessage(message.event.message)));

/** `server__tool` of an MCP call, whichever way the engine writes it; `null` for its own tools. */
function mcpCallKey(tool: ToolCallMessage['tool']): string | null {
    const name = tool.name.trim();
    if (/^mcp__/i.test(name)) return name.slice(5);
    if (/^(?:call_mcp_tool|mcp_call)$/i.test(name)) {
        const server = tool.input?.ServerName ?? tool.input?.serverName;
        // Some engines hand the name over with its quotes.
        return typeof server === 'string' ? `${server.trim().replace(/^(["'])(.*)\1$/, '$2').trim()}__` : null;
    }
    const split = /^([^:/\s]+)[:/][^:/\s]/.exec(name);
    return split ? `${split[1]}__` : null;
}
const lower = (text: string) => text.toLowerCase();
/** Engines swap what they do not allow in a name for underscores. */
const plain = (text: string) => lower(text).replace(/[^a-z0-9_]/g, '_');

export type RunningToolWait = { startedAt: number; waitLabel: string | null; isExternalMcp: boolean };

/**
 * What the answer is waiting for right now, `messages` newest first. A data service an administrator
 * named comes before the engine's own tools, and of several calls the one that has run longest.
 */
export function resolveRunningToolWait(messages: Message[], hints: readonly QuickAskMcpHint[] | undefined): RunningToolWait | null {
    let found: RunningToolWait | null = null;
    for (const message of messages) {
        // Whatever still says it is running before this was left behind.
        if (message.kind === 'user-text' || endsTurn(message)) break;
        if (message.kind !== 'tool-call' || message.tool.state !== 'running') continue;
        const key = mcpCallKey(message.tool);
        const hint = key === null ? undefined : [lower, plain].map((form) => hints?.find(({ serverName }) => serverName.trim() !== '' && form(key).startsWith(`${form(serverName.trim())}__`))).find(Boolean);
        const wait: RunningToolWait = { startedAt: message.tool.startedAt ?? message.tool.createdAt, waitLabel: hint ? hint.waitLabel.trim() || hint.name.trim() || hint.serverName : null, isExternalMcp: hint !== undefined };
        if (!found || (wait.isExternalMcp === found.isExternalMcp ? wait.startedAt <= found.startedAt : wait.isExternalMcp)) found = wait;
    }
    return found;
}

/** Whether the newest thing that counts is a question nobody has taken up yet, and since when. */
export function unansweredSince(messages: Message[], askedAt: number): number | null {
    for (const message of messages) {
        if (message.kind === 'user-text') return Math.max(message.createdAt, askedAt);
        if (message.kind !== 'agent-event') return null;
        if (endsTurn(message)) return null;
    }
    return askedAt;
}

export function quickAskStatus({ waitingForPerson, thinking, toolRunning = false, unsent, unanswered, answered, now }: {
    waitingForPerson: boolean; thinking: boolean; /** A call that takes long is not a chat that went quiet. */ toolRunning?: boolean; unsent: boolean; unanswered: number | null; answered: boolean; now: number;
}): QuickAskStatus {
    if (waitingForPerson) return 'attention';
    if (unsent) return 'stuck';
    if (thinking || toolRunning) return 'thinking';
    if (unanswered !== null) return now - unanswered < QUICK_ASK_SLOW_MS ? 'thinking' : 'stuck';
    return answered ? 'done' : 'stuck';
}
