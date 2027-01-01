import { parseClear } from '@/parsers/specialCommands';
import type { MessageQueue2, QueueItem } from '@/utils/MessageQueue2';

/** Wait without polling or claiming a normal prompt. /clear can be behind it. */
export async function waitForClaudeReset<T>(queue: MessageQueue2<T>, signal: AbortSignal): Promise<boolean> {
    const isReset = (item: QueueItem<T>) => item.isolate && !item.editing && !item.attachmentNote
        && !item.attachments?.length && parseClear(item.message).isClear;
    while (!signal.aborted && !queue.isClosed()) {
        const reset = queue.queue.find(isReset);
        if (!reset) {
            await queue.waitForChange(signal);
            continue;
        }
        if (!await queue.authorizeItem(reset.key)) continue;
        if (signal.aborted || queue.isClosed()) return false;
        const index = queue.queue.indexOf(reset);
        if (index < 0 || !isReset(reset)) continue;
        // Release the earlier prompts into history for manual resend. Withdrawing
        // would hide them, and leaving them queued would execute them after reset.
        const throughReset = new Set(queue.queue.slice(0, index + 1));
        queue.consumeWhere(item => throughReset.has(item));
        return true;
    }
    return false;
}
