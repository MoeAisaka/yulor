import type { DisplayItem } from '@/hooks/useGroupedMessages';
import type { Message } from '@/sync/typesMessage';

function extractMessageText(message: Message): string {
    switch (message.kind) {
        case 'user-text':
            return `${message.displayText ?? ''}\n${message.text ?? ''}`;
        case 'agent-text':
            return message.isThinking ? '' : (message.text ?? '');
        case 'tool-call':
            return `${message.tool?.name ?? ''} ${message.tool?.description ?? ''}`;
        case 'agent-event':
            return '';
        default:
            return '';
    }
}

export function extractDisplayItemSearchText(item: DisplayItem): string {
    if (item.type === 'message') {
        const files = item.attachedFiles?.map((file) => String(file.tool.input?.name ?? '')) ?? [];
        return [extractMessageText(item.message), ...files].join('\n');
    }
    if (item.type === 'tool-group') {
        return item.messages.map((m) => extractMessageText(m)).join('\n');
    }
    if (item.type === 'agent-work-group') {
        return item.messages.map((m) => extractMessageText(m)).join('\n');
    }
    return '';
}

/**
 * Finds indices in `displayItems` (which is newest-first for the inverted FlatList)
 * matching `query` case-insensitively. Returned order is newest-first so index 0
 * is the most recent hit.
 */
export function findMatchingDisplayItemIndices(
    displayItems: readonly DisplayItem[],
    query: string,
): number[] {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    const matches: number[] = [];
    for (let i = 0; i < displayItems.length; i++) {
        const haystack = extractDisplayItemSearchText(displayItems[i]).toLowerCase();
        if (haystack.includes(needle)) {
            matches.push(i);
        }
    }
    return matches;
}
