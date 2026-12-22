import type { Message } from './typesMessage';
import type { QueuedPrompt, QueuedPromptAttachment } from './turnQueue';
import { compareDisplayMessages } from './messageDisplayOrder';
import { getDuplicateQuestionTextIds, getReplayedNativeQuestionIds } from './nativeQuestions';
import { isImageAttachmentInput } from '@/utils/lmc/isImageAttachment';

// Existing Agents persist this success receipt as a generic event. The queue
// already acknowledges acceptance by removing the item; replaying these receipts
// in the transcript adds permanent, repeated rows. Match only this known event,
// never user/assistant text or delivery warnings. Keep the stored history intact.
const STEER_ACCEPTED_RECEIPT = 'Codex 已接收补充回复，将在当前工作中处理。';
// Older CLI builds (< 1.2.182) re-emitted the hub role announcement on every
// reconnect/metadata hydration. Collapse redundant state repeats and adjacent
// duplicate event messages at display time without mutating stored history.
const HUB_PROMOTED_NOTICE = '[hub] 本会话已成为总控：可直接处理任务，也可委派执行并验收；工具权限仍遵循当前权限设置。';
const HUB_DEMOTED_NOTICE = '[hub] 本会话已不再是总控：工具权限仍遵循当前权限设置。';

// Agents before 1.2.284 wrote Antigravity's silence into the transcript, where
// it stayed, claiming a stall long after the reply had arrived. The live row at
// the bottom of the turn says this now. Drop the match two minor versions on.
const LEGACY_STALL_NOTICE = /^当前回合已连续.*分钟无新输出/;

export function isLegacyStallNotice(message: Message): boolean {
    return message.kind === 'agent-event' && message.event.type === 'message' && LEGACY_STALL_NOTICE.test(message.event.message);
}

function isTranscriptInvisible(message: Message): boolean {
    if (message.kind === 'agent-text') {
        return Boolean(message.isThinking) || message.text.trim().length === 0;
    }
    if (message.kind === 'agent-event') {
        return message.event.type === 'engine-switch-cancelled' || message.event.type === 'ready';
    }
    return false;
}

function dedupeRedundantAgentEvents(visibleNewestFirst: Message[]): Message[] {
    if (visibleNewestFirst.length < 2) return visibleNewestFirst;
    const keptChronological: Message[] = [];
    let droppedAny = false;
    let lastHubState: 'hub' | 'non-hub' | null = null;
    let lastVisibleEventMessage: string | null = null;

    for (let i = visibleNewestFirst.length - 1; i >= 0; i--) {
        const message = visibleNewestFirst[i];
        if (isTranscriptInvisible(message)) {
            keptChronological.push(message);
            continue;
        }
        if (message.kind === 'agent-event' && message.event.type === 'message') {
            const text = message.event.message;
            if (text === HUB_PROMOTED_NOTICE) {
                if (lastHubState === 'hub') {
                    droppedAny = true;
                    continue;
                }
                lastHubState = 'hub';
                lastVisibleEventMessage = text;
                keptChronological.push(message);
                continue;
            }
            if (text === HUB_DEMOTED_NOTICE) {
                if (lastHubState === 'non-hub') {
                    droppedAny = true;
                    continue;
                }
                lastHubState = 'non-hub';
                lastVisibleEventMessage = text;
                keptChronological.push(message);
                continue;
            }
            if (lastVisibleEventMessage === text) {
                droppedAny = true;
                continue;
            }
            lastVisibleEventMessage = text;
            keptChronological.push(message);
            continue;
        }
        lastVisibleEventMessage = null;
        keptChronological.push(message);
    }

    return droppedAny ? keptChronological.reverse() : visibleNewestFirst;
}

/** Queue keys are the sender's localId, not prompt text or a derived row id.
 * Filter before turn grouping so pending input cannot split the active turn.
 * Input/output are newest-first. Consumed prompts appear at their first durable
 * release, not where they were typed while waiting. Only project display order;
 * keep the stored messages, timestamps and identities intact.
 */
export function visibleTranscriptMessages(messages: Message[], queue?: readonly { key: string }[] | null): Message[] {
    const { released, withdrawn, updated } = queueReceipts(messages);
    const replayedQuestions = getReplayedNativeQuestionIds(messages);
    const duplicateQuestionTexts = getDuplicateQuestionTextIds(messages, replayedQuestions);
    const pending = new Set(queue?.filter(item => !released.has(item.key)).map(item => item.key));
    // Receipts live in encrypted history, so withdrawal survives reconnects,
    // reloads and runner refreshes. Gather them independently of display order.
    for (const key of withdrawn) pending.add(key);
    const unmoved = new Set<Message>();
    const releasedPrompts = new Map<string, Message[]>();
    for (const message of messages) {
        if (replayedQuestions.has(message.id)) continue;
        if (duplicateQuestionTexts.has(message.id)) continue;
        if (message.kind === 'agent-event' && (
            message.event.type === 'queue-withdrawn'
            || message.event.type === 'queue-released'
            || message.event.type === 'queue-updated'
        )) continue;
        if (message.kind === 'agent-event' && message.event.type === 'message'
            && message.event.message === STEER_ACCEPTED_RECEIPT) continue;
        if (isLegacyStallNotice(message)) continue;
        const key = message.meta?.queueKey ?? (message.kind === 'user-text' ? message.localId ?? message.id : undefined);
        if (key && (withdrawn.has(key) || (message.meta?.queueKey ? !released.has(key) : pending.has(key)))) continue;
        const editedText = key ? updated.get(key)?.text : undefined;
        const projected = editedText !== undefined && message.kind === 'user-text'
            ? { ...message, text: editedText, displayText: editedText }
            : message;
        if (key && released.has(key)) {
            const group = releasedPrompts.get(key) ?? [];
            group.push(projected);
            releasedPrompts.set(key, group);
        } else {
            unmoved.add(projected);
        }
    }
    const visible: Message[] = [];
    for (const message of messages) {
        const key = message.meta?.queueKey ?? (message.kind === 'user-text' ? message.localId ?? message.id : undefined);
        const editedText = key ? updated.get(key)?.text : undefined;
        if (unmoved.has(message)) {
            visible.push(message);
        } else if (editedText !== undefined && message.kind === 'user-text') {
            for (const candidate of unmoved) {
                if (candidate.id === message.id) {
                    visible.push(candidate);
                    break;
                }
            }
        }
        if (message.kind !== 'agent-event' || message.event.type !== 'queue-released') continue;
        // A batch's keys record consumption order (including promote). Reverse
        // them for the inverted list, preserving each prompt's attachment order.
        for (const k of [...message.event.keys].reverse()) {
            if (released.get(k)?.id !== message.id) continue;
            const group = releasedPrompts.get(k);
            if (group) visible.push(...group);
            releasedPrompts.delete(k);
        }
    }
    const deduped = dedupeRedundantAgentEvents(visible);
    return deduped.length === messages.length && deduped === visible ? messages : deduped;
}

function queueReceipts(messages: Message[]) {
    const released = new Map<string, Message>();
    const withdrawn = new Set<string>();
    const updated = new Map<string, { message: Message; text: string }>();
    for (const message of messages) {
        if (message.kind !== 'agent-event') continue;
        if (message.event.type === 'queue-released') {
            for (const key of message.event.keys) {
                const previous = released.get(key);
                // A repeated receipt must not move an already displayed prompt.
                // Use server sequence when present, including across clock skew.
                if (!previous || compareDisplayMessages(previous, message) < 0) released.set(key, message);
            }
        }
        if (message.event.type === 'queue-withdrawn') withdrawn.add(message.event.key);
        if (message.event.type === 'queue-updated') {
            const prev = updated.get(message.event.key);
            // compareDisplayMessages sorts newest-first (< 0 means message is newer than prev).
            if (!prev || compareDisplayMessages(message, prev.message) < 0) {
                updated.set(message.event.key, { message, text: message.event.text });
            }
        }
    }
    return { released, withdrawn, updated };
}

const INBOX_NOTE_MARKER = '[用户随消息发来的文件已保存到本机，可直接读取]';
// The marker followed by its path list, whether kept on separate lines or
// flattened onto one. A person merely quoting the marker is left alone.
const INBOX_NOTE = /\s*\[用户随消息发来的文件已保存到本机，可直接读取\](?=\s*(?:-\s|…?\s*$))[\s\S]*$/;

/** Agents append local inbox paths to a prompt for the engine; people never need them. */
export function stripInboxNote(text: string): string {
    const stripped = text.replace(INBOX_NOTE, '');
    if (stripped !== text) return stripped;
    // A short preview can cut the marker itself in half.
    if (text.endsWith('…')) {
        const start = text.lastIndexOf('[用户随');
        if (start >= 0 && INBOX_NOTE_MARKER.startsWith(text.slice(start, -1))) return text.slice(0, start).trimEnd();
    }
    return text;
}

/** Files sent with a waiting prompt, keyed by its queue identity, oldest first. */
function queuedAttachments(messages: Message[]): Map<string, QueuedPromptAttachment[]> {
    const result = new Map<string, QueuedPromptAttachment[]>();
    const seen = new Set<string>();
    const files = messages.filter(message => message.kind === 'tool-call' && message.tool.name === 'file' && message.meta?.queueKey);
    for (const message of files.reverse().sort((a, b) => compareDisplayMessages(b, a))) {
        if (message.kind !== 'tool-call') continue;
        const input = message.tool.input as { ref?: unknown; name?: unknown; size?: unknown; assetId?: unknown; image?: QueuedPromptAttachment['image'] } | null | undefined;
        // Saved assets are deliveries from the agent, not part of a sent prompt.
        if (!input || input.assetId || typeof input.ref !== 'string' || !input.ref) continue;
        const key = message.meta!.queueKey!;
        if (seen.has(`${key}\n${input.ref}`)) continue;
        seen.add(`${key}\n${input.ref}`);
        const name = typeof input.name === 'string' ? input.name : '';
        const group = result.get(key) ?? [];
        group.push({
            id: message.id,
            ref: input.ref,
            name,
            ...(typeof input.size === 'number' ? { size: input.size } : {}),
            isImage: isImageAttachmentInput({ name, image: input.image }),
            ...(input.image ? { image: input.image } : {}),
        });
        result.set(key, group);
    }
    return result;
}

/** The same durable identity drives the strip and transcript, even when message
 * and agentState updates arrive in either order, or a fast consumer skips the
 * waiting snapshot entirely. Never infer consumption from a missing queue row.
 */
export function pendingQueuePrompts(messages: Message[], queue?: readonly QueuedPrompt[] | null): QueuedPrompt[] {
    const { released, withdrawn, updated } = queueReceipts(messages);
    const fullText = new Map<string, string>();
    for (const message of messages) {
        if (message.kind === 'user-text') {
            fullText.set(message.meta?.queueKey ?? message.localId ?? message.id, message.displayText ?? message.text);
        }
    }
    for (const [key, entry] of updated.entries()) {
        fullText.set(key, entry.text);
    }
    // The agent publishes only a short preview. Join by durable identity, even
    // on legacy queues; never copy that preview or match unrelated equal text.
    const items = new Map<string, QueuedPrompt>((queue ?? [])
        .filter(item => !released.has(item.key) && !withdrawn.has(item.key))
        .map(item => [item.key, { ...item, copyText: fullText.get(item.key) }]));
    const awaiting = messages.filter(message => message.kind === 'user-text' && message.meta?.queueKey)
        .sort((a, b) => a.createdAt - b.createdAt);
    // A composer only marks a prompt `queue` while it sees the engine working,
    // so a later prompt a person sent without that mark means the engine was
    // idle by then — and an idle engine has drained its queue. Without this, a
    // prompt whose release receipt never reached this tab kept spinning in the
    // strip for good. The agent's own queue above still shows anything real.
    const lastIdleSend = messages.reduce<Message | null>((latest, message) => (
        message.kind === 'user-text' && !message.meta?.queueKey && message.meta?.sentFrom
            && (!latest || isLater(message, latest)) ? message : latest
    ), null);
    for (const message of awaiting) {
        if (message.kind !== 'user-text') continue;
        const key = message.meta!.queueKey!;
        if (items.has(key) || released.has(key) || withdrawn.has(key)) continue;
        if (lastIdleSend && isLater(lastIdleSend, message)) continue;
        const preview = (message.displayText ?? message.text).replace(/\s+/g, ' ').trim();
        items.set(key, { key, preview: preview.length > 120 ? preview.slice(0, 119) + '…' : preview, createdAt: message.createdAt, awaitingAgent: true, copyText: fullText.get(key) });
    }
    const attachments = queuedAttachments(messages);
    return [...items.values()].map((item) => {
        const files = attachments.get(item.key);
        return {
            ...item,
            preview: stripInboxNote(item.preview),
            ...(item.copyText !== undefined ? { copyText: stripInboxNote(item.copyText) } : {}),
            ...(files ? { attachments: files } : {}),
        };
    });
}

function isLater(a: Message, b: Message): boolean {
    if (a.serverSeq !== undefined && b.serverSeq !== undefined) return a.serverSeq > b.serverSeq;
    return a.createdAt > b.createdAt;
}
