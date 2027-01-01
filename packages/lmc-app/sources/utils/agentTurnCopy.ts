import { stripInlineComposerPrediction } from 'lmc-wire';

export type AgentTurnCopyMessage = {
    id: string;
    kind: string;
    text?: string;
    isThinking?: boolean;
};

function hasPrecedingReply(
    messages: readonly AgentTurnCopyMessage[],
    ignoredUserIndex: number,
    ignoredTurnBoundaryIds?: ReadonlySet<string>,
): boolean {
    for (let j = ignoredUserIndex + 1; j < messages.length; j++) {
        const prev = messages[j];
        if (prev.kind === 'user-text') return false;
        if (prev.kind === 'agent-event' || prev.isThinking || ignoredTurnBoundaryIds?.has(prev.id)) {
            continue;
        }
        if (prev.kind === 'agent-text') {
            if (!prev.text?.trim()) continue;
            return true;
        }
        return false;
    }
    return false;
}

/**
 * Builds the copy payload for each completed assistant turn and attaches it to
 * that turn's final text block. Messages are newest-first, while copied text
 * should read in chronological order.
 */
export function buildAgentTurnCopyTextByMessageId(
    messages: readonly AgentTurnCopyMessage[],
    options: { currentTurnComplete: boolean; ignoredTurnBoundaryIds?: ReadonlySet<string> },
): Map<string, string> {
    const messagesByTurn = new Map<number, AgentTurnCopyMessage[]>();
    let turn = 0;

    for (let i = 0; i < messages.length; i++) {
        const message = messages[i];
        if (message.kind === 'agent-text' && !message.isThinking && message.text?.trim()) {
            const turnMessages = messagesByTurn.get(turn) ?? [];
            turnMessages.push(message);
            messagesByTurn.set(turn, turnMessages);
        }
        if (
            message.kind === 'user-text'
            && (!options.ignoredTurnBoundaryIds?.has(message.id) || hasPrecedingReply(messages, i, options.ignoredTurnBoundaryIds))
        ) {
            turn++;
        }
    }

    const result = new Map<string, string>();
    for (const [turnNumber, turnMessagesNewestFirst] of messagesByTurn) {
        if (turnNumber === 0 && !options.currentTurnComplete) {
            continue;
        }
        const finalMessage = turnMessagesNewestFirst[0];
        const copyText = [...turnMessagesNewestFirst]
            .reverse()
            .map((message) => stripInlineComposerPrediction(message.text!).trim())
            .filter(Boolean)
            .join('\n\n');
        if (finalMessage && copyText) {
            result.set(finalMessage.id, copyText);
        }
    }

    return result;
}