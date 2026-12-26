/** What the Quick Ask card shows of a chat: questions, answers and one word on where it stands. */
import { isBlankUserText } from '@/components/parseLocalCommandMessage';
import { isEngineSwitchRequest } from '@/sync/engineSwitchProgress';
import { isMailDelivery } from '@/sync/orchestrationTasks';
import { visibleTranscriptMessages } from '@/sync/queuedMessageVisibility';
import type { Message } from '@/sync/typesMessage';
import { isAbortedByUserEventMessage } from '@/utils/stoppedByUserNotice';

/** An engine that has not picked a question up by now is worth a look in the full chat. */
export const QUICK_ASK_SLOW_MS = 60_000;
const SHOWN_ROWS = 60;

export type QuickAskRow = { id: string; kind: 'user' | 'answer'; text: string };
export type QuickAskStatus = 'attention' | 'thinking' | 'stuck' | 'done';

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
            rows.push({ id: message.id, kind: 'answer', text: message.text });
        }
    }
    // Until the first message reaches the store, the question is already on the card.
    if (first && rows.every((row) => row.kind !== 'user')) rows.unshift({ id: 'asked', kind: 'user', text: displayQuestion });
    return rows.slice(-SHOWN_ROWS);
}

/** Whether the newest thing that counts is a question nobody has taken up yet, and since when. */
export function unansweredSince(messages: Message[], askedAt: number): number | null {
    for (const message of messages) {
        if (message.kind === 'user-text') return Math.max(message.createdAt, askedAt);
        if (message.kind !== 'agent-event') return null;
        const { event } = message;
        if (event.type === 'ready' || event.type === 'limit-reached' || (event.type === 'message' && isAbortedByUserEventMessage(event.message))) return null;
    }
    return askedAt;
}

export function quickAskStatus({ waitingForPerson, thinking, unsent, unanswered, answered, now }: {
    waitingForPerson: boolean; thinking: boolean; unsent: boolean; unanswered: number | null; answered: boolean; now: number;
}): QuickAskStatus {
    if (waitingForPerson) return 'attention';
    if (unsent) return 'stuck';
    if (thinking) return 'thinking';
    if (unanswered !== null) return now - unanswered < QUICK_ASK_SLOW_MS ? 'thinking' : 'stuck';
    return answered ? 'done' : 'stuck';
}
