import { isGeneratedImageTool } from '@/utils/lmc/generatedImage';
import * as React from 'react';
import { Message, ToolCallMessage, UserTextMessage } from '@/sync/typesMessage';
import { isHandoffDelivery } from '@/sync/engineHandoff';
import { isEngineSwitchRequest } from '@/sync/engineSwitchProgress';
import { isMailDelivery } from '@/sync/orchestrationTasks';
import { isUserSlashCommandEcho, parseLocalCommandMessage } from '@/components/parseLocalCommandMessage';
import { knownTools } from '@/components/tools/knownTools';
import { getToolSummaryCategory, isInteractiveQuestionToolName } from '@/utils/toolDisplay';
import { buildBrowserRunIndex, isBrowserRunMessage } from '@/utils/lmc/browserToolRuns';
import { isStandaloneOrchestrationToolCall } from '@/utils/lmc/orchestrationTools';
import { buildHubWorkerCardIndex } from '@/components/lmc/hubWorkerCardIndex';
import { buildTurnSavedFilesIndex } from '@/utils/lmc/turnSavedFiles';
import { isPatrolWakeup } from '@/utils/lmc/patrolWakeup';
import { parseSpecialistReceipt, parseSpecialistDispatch } from '@/utils/lmc/specialistMessage';
import { isLiaisonTranscriptMessage } from '@/utils/lmc/liaisonMessage';
import { isThinkingMessage, isThinkingPermission, thinkingText } from '@/utils/lmc/thinkingSegments';
import { t } from '@/text';

// Display item types for the grouped message list
export type TextItem = {
    type: 'message';
    id: string;
    message: Message;
    /** Files the user sent with this prompt, in send order; drawn inside its bubble. */
    attachedFiles?: ToolCallMessage[];
    /** Everything thought during the turn, oldest first; `message` is the first of them. */
    thinking?: Message[];
};

export type ToolGroupItem = {
    type: 'tool-group';
    id: string;
    messages: Message[];
    hasRunning: boolean;
    hasPendingPermission: boolean;
};

export type AgentWorkGroupItem = {
    type: 'agent-work-group';
    id: string;
    messages: Message[];
    hasRunning: boolean;
    hasPendingPermission: boolean;
    startedAt: number;
    completedAt: number | null;
    /** A tool completing is not evidence of a visible answer. */
    hasFinalAnswer?: boolean;
    /** True when a newer user turn already exists after this group (turn > 0). */
    superseded?: boolean;
};

export type ToolDisplayItem = TextItem | ToolGroupItem;
export type DisplayItem = TextItem | ToolGroupItem | AgentWorkGroupItem;

type GroupingOptions = {
    collapseCurrentTurn?: boolean;
    timelineCurrentTurn?: boolean;
    absorbedMessageIds?: ReadonlySet<string>;
};

/**
 * The messages array is newest-first for the inverted FlatList.
 *
 * When enabled, intermediate agent work in a turn is collapsed into an
 * AgentWorkGroupItem while the final agent text remains visible. Tool calls
 * that remain outside a work group are collapsed only when adjacent visible
 * tool calls form a run. When disabled, every message passes through.
 *
 * Either way, all the thinking in one turn is drawn as a single item.
 */
export function useGroupedMessages(
    messages: Message[],
    enabled: boolean = true,
    options: GroupingOptions = {},
): DisplayItem[] {
    const collapseCurrentTurn = options.collapseCurrentTurn ?? true;
    const timelineCurrentTurn = options.timelineCurrentTurn ?? false;
    const absorbedMessageIds = options.absorbedMessageIds;
    return React.useMemo(() => {
        return groupMessagesForDisplay(messages, enabled, { collapseCurrentTurn, timelineCurrentTurn, absorbedMessageIds });
    }, [messages, enabled, collapseCurrentTurn, timelineCurrentTurn, absorbedMessageIds]);
}

export function groupMessagesForDisplay(
    messages: Message[],
    enabled: boolean = true,
    options: GroupingOptions = {},
): DisplayItem[] {
    const absorbedMessageIds = options.absorbedMessageIds ?? collectAbsorbedMessageIds(messages);
    const turnOf = getTurnAssignments(messages, absorbedMessageIds);
    if (!enabled) {
        const thinkingAt = collectTurnThinking(messages, turnOf, absorbedMessageIds);
        const items: DisplayItem[] = [];
        messages.forEach((msg, index) => {
            const thinking = thinkingAt.get(index);
            if (thinking) items.push(thinking);
            else if (!absorbedMessageIds.has(msg.id) && !isThinkingMessage(msg)) items.push({ type: 'message', id: msg.id, message: msg });
        });
        return mergeUserAttachments(items);
    }

    const collapseCurrentTurn = options.collapseCurrentTurn ?? true;
    const workGroups = collectAgentWorkGroups(messages, turnOf, collapseCurrentTurn, options.timelineCurrentTurn ?? false, absorbedMessageIds);
    const hiddenWorkIndexes = new Set<number>();
    const workGroupByOldestIndex = new Map<number, AgentWorkGroupItem>();
    const workGroupStartByTurn = new Map<number, number>();

    for (const group of workGroups) {
        workGroupByOldestIndex.set(group.oldestIdx, group.item);
        workGroupStartByTurn.set(turnOf[group.oldestIdx], group.oldestIdx);
        for (const index of group.hiddenIndexes) {
            hiddenWorkIndexes.add(index);
        }
    }

    const visibleForToolGrouping = (msg: Message, index: number): boolean => {
        // Keep every current-turn tool call visible while the agent is still
        // working. Once the turn completes, its intermediate work is folded
        // into one AgentWorkGroupItem above the final response.
        if (!collapseCurrentTurn && turnOf[index] === 0) return false;
        if (hiddenWorkIndexes.has(index)) return false;
        if (isInvisibleMessage(msg) || absorbedMessageIds.has(msg.id) || isUserAttachment(msg) || isStandaloneCard(msg)) return false;
        return msg.kind === 'tool-call' && !isInteractiveQuestionToolName(msg.tool.name);
    };

    const thinkingAt = collectTurnThinking(messages, turnOf, absorbedMessageIds, workGroupStartByTurn);
    const toolRuns = collectToolRuns(messages, visibleForToolGrouping, absorbedMessageIds);

    // Build display items — groups are emitted at their oldest hidden member
    // so the visual order remains user message → collapsed work → final answer.
    const result: DisplayItem[] = [];
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];

        if (hiddenWorkIndexes.has(i)) {
            const workGroup = workGroupByOldestIndex.get(i);
            if (workGroup) {
                result.push(workGroup);
            }
            // Pushed after the group, which in a newest-first list is the row above it.
            const thinking = thinkingAt.get(i);
            if (thinking) result.push(thinking);
            continue;
        }

        if (isThinkingMessage(msg)) {
            const thinking = thinkingAt.get(i);
            if (thinking) result.push(thinking);
            continue;
        }

        if (isInvisibleMessage(msg) || absorbedMessageIds.has(msg.id)) continue;

        if (isUserAttachment(msg)) {
            result.push({ type: 'message', id: msg.id, message: msg });
            continue;
        }

        if (msg.kind === 'tool-call') {
            const info = toolRuns.get(i);
            if (info && info.msgs.length > 1 && i === info.oldestIdx) {
                let hasRunning = false;
                for (const m of info.msgs) {
                    if (m.kind === 'tool-call' && m.tool.state === 'running') {
                        hasRunning = true;
                        break;
                    }
                }
                const chronologicalMessages = [...info.msgs].reverse();
                result.push({
                    type: 'tool-group',
                    id: `group-${chronologicalMessages[0].id}`,
                    messages: chronologicalMessages,
                    hasRunning,
                    hasPendingPermission: hasPendingPermission(info.msgs),
                });
            }
            if (info && info.msgs.length > 1) {
                continue;
            }
        }

        // Standalone messages (user text, agent text, events)
        result.push({ type: 'message', id: msg.id, message: msg });
    }

    return mergeUserAttachments(result);
}

// Same reason as `attachedFilesByHost` below: an unchanged card keeps its array.
const thinkingByFirst = new WeakMap<Message, Message[]>();

/**
 * One item per turn for everything the agent thought in it, keyed by the index
 * it is drawn at: where the thinking began, or above the turn's work group when
 * that starts earlier.
 */
function collectTurnThinking(
    messages: Message[],
    turnOf: number[],
    absorbedMessageIds: ReadonlySet<string>,
    workGroupStartByTurn?: ReadonlyMap<number, number>,
): Map<number, TextItem> {
    const byTurn = new Map<number, { oldestIdx: number; thoughts: Message[] }>();
    for (let i = messages.length - 1; i >= 0; i--) {
        const msg = messages[i];
        if (!isThinkingMessage(msg) || absorbedMessageIds.has(msg.id) || !thinkingText(msg)) continue;
        const turn = byTurn.get(turnOf[i]);
        if (turn) turn.thoughts.push(msg);
        else byTurn.set(turnOf[i], { oldestIdx: i, thoughts: [msg] });
    }
    const result = new Map<number, TextItem>();
    for (const [turn, { oldestIdx, thoughts }] of byTurn) {
        const first = thoughts[0];
        const previous = thinkingByFirst.get(first);
        const thinking = previous && previous.length === thoughts.length && previous.every((msg, index) => msg === thoughts[index]) ? previous : thoughts;
        thinkingByFirst.set(first, thinking);
        result.set(Math.max(oldestIdx, workGroupStartByTurn?.get(turn) ?? -1), { type: 'message', id: first.id, message: first, thinking });
    }
    return result;
}

/** The thinking row of the newest turn, if it has one. Items are newest-first. */
export function latestTurnThinkingId(items: readonly DisplayItem[]): string | null {
    for (const item of items) {
        if (item.type !== 'message') continue;
        if (item.thinking) return item.id;
        if (item.message.kind === 'user-text') return null;
    }
    return null;
}

/** One send stamps its files and text within moments of each other. */
const ATTACHMENT_MERGE_WINDOW_MS = 120_000;

/** A file the user sent. Deliveries from the agent carry an `assetId` and stay on their own. */
export function isUserSentFileAttachment(msg: Message): msg is ToolCallMessage {
    if (msg.kind !== 'tool-call' || msg.tool.name !== 'file') return false;
    const input = msg.tool.input as { ref?: unknown; name?: unknown; assetId?: unknown } | null | undefined;
    return !!input && typeof input.ref === 'string' && input.ref.length > 0
        && typeof input.name === 'string' && input.assetId == null;
}

/** Whether this prompt is drawn as the user's own bubble, so files can live inside it. */
function canHostAttachments(msg: Message): msg is UserTextMessage {
    if (msg.kind !== 'user-text') return false;
    const { text, displayText, localId } = msg;
    if (isEngineSwitchRequest(text) || isMailDelivery(text)) return false;
    if (isHandoffDelivery(text, localId != null, displayText)) return false;
    // Drawn as a divider, which has no room for files.
    if (isPatrolWakeup(msg) || isLiaisonTranscriptMessage(msg) || parseSpecialistReceipt(msg)) return false;
    // A raw slash-command echo may be hidden altogether; never hide files with it.
    if (isUserSlashCommandEcho(text, localId != null)) return false;
    const kind = parseLocalCommandMessage(displayText || text).kind;
    return kind !== 'caveat' && kind !== 'goal-confirmation';
}

function isSentWith(file: ToolCallMessage, host: UserTextMessage): boolean {
    // Both halves of one send carry the same queue identity, or neither does.
    if (file.meta?.queueKey !== host.meta?.queueKey) return false;
    const fileActor = file.meta?.actor?.id;
    const hostActor = host.meta?.actor?.id;
    if (fileActor && hostActor && fileActor !== hostActor) return false;
    return Math.abs(host.createdAt - file.createdAt) <= ATTACHMENT_MERGE_WINDOW_MS;
}

// Regrouping happens on every message change. Handing back the same array keeps
// an unchanged bubble's memoised row from re-rendering while a reply streams.
const attachedFilesByHost = new WeakMap<Message, ToolCallMessage[]>();

function stableAttachedFiles(host: Message, files: ToolCallMessage[]): ToolCallMessage[] {
    const previous = attachedFilesByHost.get(host);
    if (previous && previous.length === files.length && previous.every((file, index) => file === files[index])) return previous;
    attachedFilesByHost.set(host, files);
    return files;
}

/**
 * Items are newest-first, so a prompt's files directly follow it. Purely a
 * display projection: stored messages keep their identities.
 */
function mergeUserAttachments(items: DisplayItem[]): DisplayItem[] {
    const result: DisplayItem[] = [];
    for (let i = 0; i < items.length; i++) {
        const item = items[i];
        if (item.type !== 'message' || !canHostAttachments(item.message)) {
            result.push(item);
            continue;
        }
        const files: ToolCallMessage[] = [];
        while (i + 1 < items.length) {
            const next = items[i + 1];
            if (next.type !== 'message' || !isUserSentFileAttachment(next.message) || !isSentWith(next.message, item.message)) break;
            files.push(next.message);
            i++;
        }
        result.push(files.length > 0 ? { ...item, attachedFiles: stableAttachedFiles(item.message, files.reverse()) } : item);
    }
    return result;
}

export function groupToolCallsForDisplay(
    messages: Message[],
    enabled: boolean = true,
    options: { groupSingleToolCalls?: boolean } = {},
): ToolDisplayItem[] {
    if (!enabled) {
        return messages.map((msg) => ({ type: 'message', id: msg.id, message: msg } as TextItem));
    }

    const groupSingleToolCalls = options.groupSingleToolCalls ?? false;
    const toolRuns = collectToolRuns(messages, (msg) => {
        if (msg.kind !== 'tool-call' || isInteractiveQuestionToolName(msg.tool.name)) return false;
        if (isInvisibleMessage(msg) || isUserAttachment(msg) || isStandaloneCard(msg)) return false;
        return true;
    });

    const result: ToolDisplayItem[] = [];
    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];

        if (isInvisibleMessage(msg)) continue;

        if (isUserAttachment(msg)) {
            result.push({ type: 'message', id: msg.id, message: msg });
            continue;
        }

        if (msg.kind === 'tool-call') {
            const info = toolRuns.get(i);
            const shouldGroupRun = info && (info.msgs.length > 1 || groupSingleToolCalls);
            if (shouldGroupRun && i === info.oldestIdx) {
                let hasRunning = false;
                for (const m of info.msgs) {
                    if (m.kind === 'tool-call' && m.tool.state === 'running') {
                        hasRunning = true;
                        break;
                    }
                }
                const chronologicalMessages = [...info.msgs].reverse();
                result.push({
                    type: 'tool-group',
                    id: `group-${chronologicalMessages[0].id}`,
                    messages: chronologicalMessages,
                    hasRunning,
                    hasPendingPermission: hasPendingPermission(info.msgs),
                });
            }
            if (shouldGroupRun) {
                continue;
            }
        }

        result.push({ type: 'message', id: msg.id, message: msg });
    }

    return result;
}

function hasPrecedingAssistantReply(
    messages: readonly Message[],
    absorbedUserIndex: number,
    absorbedMessageIds: ReadonlySet<string>,
): boolean {
    for (let j = absorbedUserIndex + 1; j < messages.length; j++) {
        const prev = messages[j];
        if (prev.kind === 'user-text') return false;
        if (prev.kind === 'agent-event' || isThinkingMessage(prev) || isInvisibleMessage(prev) || absorbedMessageIds.has(prev.id)) {
            continue;
        }
        return prev.kind === 'agent-text';
    }
    return false;
}

function getTurnAssignments(messages: Message[], absorbedMessageIds: ReadonlySet<string>): number[] {
    // Newest-first → turn 0 is the current assistant turn.
    // Worker report mails absorbed into an execution unit card do not split an
    // active in-turn `await_report` flow, but when a mail wakes the Hub AFTER
    // the Hub already yielded a previous turn with an assistant reply, it starts
    // a fresh turn so older replies never merge into the new turn's timeline.
    const turnOf = new Array<number>(messages.length);
    let turn = 0;
    for (let i = 0; i < messages.length; i++) {
        turnOf[i] = turn;
        if (
            messages[i].kind === 'user-text'
            && (!absorbedMessageIds.has(messages[i].id) || hasPrecedingAssistantReply(messages, i, absorbedMessageIds))
        ) {
            turn++;
        }
    }
    return turnOf;
}

function collectToolRuns(
    messages: Message[],
    shouldInclude: (msg: Message, index: number) => boolean,
    absorbedMessageIds?: ReadonlySet<string>,
): Map<number, { msgs: Message[]; oldestIdx: number }> {
    const runsByIndex = new Map<number, { msgs: Message[]; oldestIdx: number }>();
    let current: { indexes: number[]; msgs: Message[] } | null = null;

    const flush = () => {
        if (!current || current.msgs.length === 0) {
            current = null;
            return;
        }
        const oldestIdx = current.indexes[current.indexes.length - 1];
        const run = { msgs: current.msgs, oldestIdx };
        for (const index of current.indexes) {
            runsByIndex.set(index, run);
        }
        current = null;
    };

    for (let i = 0; i < messages.length; i++) {
        const msg = messages[i];
        if (!shouldInclude(msg, i)) {
            // Thinking is drawn once per turn elsewhere, so it does not break up a run of tools.
            if (!isInvisibleMessage(msg) && !isThinkingMessage(msg) && !absorbedMessageIds?.has(msg.id)) {
                flush();
            }
            continue;
        }
        if (!current) {
            current = { indexes: [], msgs: [] };
        }
        current.indexes.push(i);
        current.msgs.push(msg);
    }
    flush();

    return runsByIndex;
}

function collectAgentWorkGroups(
    messages: Message[],
    turnOf: number[],
    collapseCurrentTurn: boolean,
    timelineCurrentTurn: boolean,
    absorbedMessageIds: ReadonlySet<string>,
): Array<{
    item: AgentWorkGroupItem;
    hiddenIndexes: number[];
    oldestIdx: number;
}> {
    const segments = new Map<number, number[]>();
    for (let i = 0; i < messages.length; i++) {
        const turn = turnOf[i];
        if (!segments.has(turn)) {
            segments.set(turn, []);
        }
        segments.get(turn)!.push(i);
    }

    const groups: Array<{
        item: AgentWorkGroupItem;
        hiddenIndexes: number[];
        oldestIdx: number;
    }> = [];

    for (const [turn, indexes] of segments) {
        const active = turn === 0 && !collapseCurrentTurn;
        if (active && !timelineCurrentTurn) {
            continue;
        }

        const visibleAgentIndexes = indexes.filter((index) => {
            const msg = messages[index];
            if (msg.kind === 'user-text' || msg.kind === 'agent-event') return false;
            if (isThinkingMessage(msg)) return false;
            if (msg.kind === 'tool-call' && (isGeneratedImageTool(msg.tool) || parseSpecialistDispatch(msg.tool) || isThinkingPermission(msg.tool))) return false;
            if (isInvisibleMessage(msg) || absorbedMessageIds.has(msg.id) || isUserAttachment(msg)) return false;
            if (msg.kind === 'tool-call' && isInteractiveQuestionToolName(msg.tool.name)) return false;
            return true;
        });

        const finalTextIndex = visibleAgentIndexes.find((index) => messages[index].kind === 'agent-text');
        if (!active && finalTextIndex === undefined && !timelineCurrentTurn) continue;
        if (active && !visibleAgentIndexes.some(index => messages[index].kind === 'tool-call')) continue;

        const hiddenIndexes = active || finalTextIndex === undefined ? visibleAgentIndexes : visibleAgentIndexes.filter((index) =>
            timelineCurrentTurn ? index !== finalTextIndex : index > finalTextIndex);
        if (hiddenIndexes.length === 0) continue;
        // Turns containing only Hub/Worker or browser cards (and prose) render
        // directly in the main stream without an empty grey process wrapper.
        const hasOrdinaryWorkTool = hiddenIndexes.some((index) => {
            const m = messages[index];
            return m.kind === 'tool-call' && !isStandaloneCard(m);
        });
        if (!hasOrdinaryWorkTool && hiddenIndexes.some((index) => isStandaloneCard(messages[index]))) {
            continue;
        }

        const answer = finalTextIndex === undefined ? undefined : messages[finalTextIndex];
        const hasFinalAnswer = !active && finalTextIndex !== undefined && answer?.kind === 'agent-text' && !!answer.text.replace(/[\s\u200b-\u200f\ufeff]/g, '')
            && !visibleAgentIndexes.some(index => {
                const msg = messages[index];
                return msg.kind === 'tool-call' && (index < finalTextIndex || (msg.tool.completedAt ?? msg.createdAt) > answer.createdAt);
            });
        const oldestIdx = Math.max(...hiddenIndexes);
        const hiddenMessages = hiddenIndexes.map((index) => messages[index]);
        const startedAt = Math.min(...hiddenMessages.map((msg) => msg.createdAt));
        const completedAt = active ? null : Math.max(finalTextIndex === undefined ? startedAt : messages[finalTextIndex].createdAt, ...hiddenMessages.map(msg =>
            msg.kind === 'tool-call' ? msg.tool.completedAt ?? msg.createdAt : msg.createdAt));

        groups.push({
            hiddenIndexes,
            oldestIdx,
            item: {
                type: 'agent-work-group',
                id: `work-${messages[oldestIdx].id}`,
                messages: hiddenMessages,
                hasRunning: active,
                hasPendingPermission: hasPendingPermission(hiddenMessages),
                startedAt,
                completedAt,
                hasFinalAnswer,
                superseded: turn > 0,
            },
        });
    }

    return groups;
}

/** Calls drawn as a card of their own in the stream, never inside a process group. */
function isStandaloneCard(msg: Message): boolean {
    return isStandaloneOrchestrationToolCall(msg) || isBrowserRunMessage(msg)
        || (msg.kind === 'tool-call' && (isThinkingMessage(msg) || isThinkingPermission(msg.tool) || Boolean(isGeneratedImageTool(msg.tool) || parseSpecialistDispatch(msg.tool))));
}

/** What `ChatList` passes in, for callers that hold only the messages. */
function collectAbsorbedMessageIds(messages: Message[]): ReadonlySet<string> {
    const workers = buildHubWorkerCardIndex(messages).absorbedMessageIds;
    const browser = buildBrowserRunIndex(messages, { isInvisible: isInvisibleMessage, ignoredIds: workers }).absorbedMessageIds;
    const savedFiles = buildTurnSavedFilesIndex(messages, { ignoredIds: workers }).absorbedMessageIds;
    if (browser.size === 0 && savedFiles.size === 0) return workers;
    return new Set([...workers, ...browser, ...savedFiles]);
}

/** Returns true for messages that render as null and should be excluded entirely */
export function isInvisibleMessage(msg: Message): boolean {
    // Provider reasoning summaries have their own collapsible row.
    if (msg.kind === 'tool-call') {
        // So does a reasoning call with a decision attached: hiding it would hide the buttons.
        if (msg.tool.name === 'CodexReasoning' || isThinkingPermission(msg.tool)) return false;
        const known = knownTools[msg.tool.name as keyof typeof knownTools] as any;
        return known?.hidden === true;
    }
    if (msg.kind === 'agent-text') {
        if (msg.text.trim().length === 0) return true;
    }
    return false;
}

/** User-sent file/image attachments should never be collapsed into a group */
function isUserAttachment(msg: Message): boolean {
    return msg.kind === 'tool-call' && msg.tool.name === 'file';
}

function hasPendingPermission(messages: Message[]): boolean {
    return messages.some((msg) => (
        msg.kind === 'tool-call'
        && msg.tool.permission?.status === 'pending'
    ));
}

/** Generate a human-readable summary of tools in a group */
export function generateGroupSummary(messages: Message[]): string {
    const counts: Record<string, number> = {};

    for (const msg of messages) {
        if (msg.kind === 'tool-call') {
            const category = getToolSummaryCategory(msg.tool.name);
            counts[category] = (counts[category] || 0) + 1;
        }
    }

    const parts: string[] = [];

    if (counts.edit) parts.push(t('toolGroup.editedFiles', { count: counts.edit }));
    if (counts.read) parts.push(t('toolGroup.readFiles', { count: counts.read }));
    if (counts.terminal) parts.push(t('toolGroup.ranCommands', { count: counts.terminal }));
    if (counts.search) parts.push(t('toolGroup.searched', { count: counts.search }));
    if (counts.web) parts.push(t('toolGroup.fetchedUrls', { count: counts.web }));
    if (counts.task) parts.push(t('toolGroup.ranTasks', { count: counts.task }));
    if (counts.other) parts.push(t('toolGroup.usedTools', { count: counts.other }));

    return parts.join(', ') || t('toolGroup.usedTools', { count: messages.length });
}

export function formatWorkDuration(durationMs: number): string {
    const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (hours > 0) {
        return `${hours}h${minutes}m`;
    }
    if (minutes > 0) {
        return `${minutes}m${seconds}s`;
    }
    return `${seconds}s`;
}
