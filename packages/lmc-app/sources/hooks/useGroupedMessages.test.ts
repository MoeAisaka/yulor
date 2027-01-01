import { describe, expect, it, vi } from 'vitest';
import { generateGroupSummary, groupMessagesForDisplay, groupToolCallsForDisplay, latestTurnThinkingId } from './useGroupedMessages';
import { Message, ToolCallMessage } from '@/sync/typesMessage';
import { visibleTranscriptMessages } from '@/sync/queuedMessageVisibility';
import { buildAgentTurnCopyTextByMessageId } from '@/utils/agentTurnCopy';

vi.mock('@/components/tools/knownTools', () => ({
    knownTools: {
        Skill: { hidden: true },
        CodexReasoning: { hidden: true },
        GeminiReasoning: { hidden: true },
        think: { hidden: true },
    },
}));

vi.mock('@/text', () => ({
    t: (key: string, params?: { count?: number }) => `${key}:${params?.count ?? ''}`,
}));

function toolMessage(id: string, createdAt: number, options: { pendingPermission?: boolean; state?: ToolCallMessage['tool']['state'] } = {}): ToolCallMessage {
    const state = options.state ?? 'completed';
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt,
        tool: {
            name: 'CodexBash',
            state,
            input: { command: id },
            createdAt,
            startedAt: createdAt,
            completedAt: state === 'running' ? null : createdAt + 1,
            description: id,
            ...(options.pendingPermission
                ? {
                    permission: {
                        id: `permission-${id}`,
                        status: 'pending' as const,
                    },
                }
                : {}),
        },
        children: [],
    };
}

function namedToolMessage(id: string, name: string, createdAt: number): ToolCallMessage {
    const message = toolMessage(id, createdAt);
    return {
        ...message,
        tool: {
            ...message.tool,
            name,
        },
    };
}

describe('useGroupedMessages', () => {
    it.each(['Bash', 'exec_command'])('groups %s work and turn-copy text at queue release, not original input', name => {
        const queued: Message = { kind: 'user-text', id: 'queued', localId: 'key', createdAt: 2, text: 'next', meta: { queueKey: 'key' } };
        const before: Message = { kind: 'agent-text', id: 'before', localId: null, createdAt: 4, text: 'Before release' };
        const after: Message = { kind: 'agent-text', id: 'after', localId: null, createdAt: 7, text: 'After release' };
        const messages: Message[] = [after, namedToolMessage('new-tool', name, 6),
            { kind: 'agent-event', id: 'released', createdAt: 5, event: { type: 'queue-released', keys: ['key'] } },
            before, namedToolMessage('old-tool-2', name, 3), queued, namedToolMessage('old-tool-1', name, 1)];
        const visible = visibleTranscriptMessages(messages);
        const items = groupMessagesForDisplay(visible, true, { timelineCurrentTurn: true });
        expect(items.map(item => item.id)).toEqual(['after', 'work-new-tool', 'queued', 'before', 'work-old-tool-1']);
        expect(items.at(-1)).toMatchObject({ messages: [{ id: 'old-tool-2' }, { id: 'old-tool-1' }] });
        expect([...buildAgentTurnCopyTextByMessageId(visible, { currentTurnComplete: true })])
            .toEqual([['after', 'After release'], ['before', 'Before release']]);
    });

    it.each(['Bash', 'exec_command'])('keeps the %s timeline identity through streaming and completion', name => {
        const user: Message = { kind: 'user-text', id: 'prompt', localId: null, createdAt: 1, text: 'check' };
        const call = namedToolMessage('first', name, 2);
        const answer: Message = { kind: 'agent-text', id: 'answer', localId: null, createdAt: 5, text: 'done' };
        const active = groupMessagesForDisplay([call, user], true, { collapseCurrentTurn: false, timelineCurrentTurn: true });
        expect(active[0]).toMatchObject({ type: 'agent-work-group', id: 'work-first', completedAt: null, hasRunning: true });
        const finished = groupMessagesForDisplay([answer, call, user], true, { timelineCurrentTurn: true });
        expect(finished[0]).toMatchObject({ type: 'message', id: 'answer' });
        expect(finished[1]).toMatchObject({ type: 'agent-work-group', id: 'work-first', completedAt: 5, hasRunning: false });
    });
    it.each(['AskUserQuestion', 'request_user_input', 'ask_question'])('keeps %s actionable outside the timeline, and older turns separate', name => {
        const question = namedToolMessage('question', name, 6);
        const call = toolMessage('approval', 5, { pendingPermission: true, state: 'running' });
        const prompt: Message = { kind: 'user-text', id: 'prompt', localId: null, createdAt: 4, text: 'next' };
        const previous: Message = { kind: 'agent-text', id: 'previous', localId: null, createdAt: 3, text: 'done' };
        const items = groupMessagesForDisplay([question, call, prompt, previous, toolMessage('old', 1)], true, { collapseCurrentTurn: false, timelineCurrentTurn: true });
        expect(items[0]).toMatchObject({ type: 'message', id: 'question' });
        expect(items[1]).toMatchObject({ type: 'agent-work-group', hasPendingPermission: true, completedAt: null });
        expect(items.at(-1)).toMatchObject({ type: 'agent-work-group', id: 'work-old', completedAt: 3 });
    });
    it('retains a failed tool-only turn without inventing a final response', () => {
        const items = groupMessagesForDisplay([toolMessage('failed', 2, { state: 'error' })], true, { timelineCurrentTurn: true });
        expect(items).toHaveLength(1);
        expect(items[0]).toMatchObject({ type: 'agent-work-group', hasRunning: false, completedAt: 3 });
    });
    it('leaves text-only streaming replies visible', () => {
        const answer: Message = { kind: 'agent-text', id: 'answer', localId: null, createdAt: 5, text: 'hello' };
        expect(groupMessagesForDisplay([answer], true, { collapseCurrentTurn: false, timelineCurrentTurn: true })).toEqual([{ type: 'message', id: answer.id, message: answer }]);
    });
    it('classifies Rig tool families in group summaries', () => {
        const messages = [
            namedToolMessage('terminal', 'exec_command', 1),
            namedToolMessage('edit', 'apply_patch', 2),
            namedToolMessage('read', 'read_agent_history', 3),
            namedToolMessage('search', 'list_workspaces', 4),
            namedToolMessage('task', 'spawn_agent', 5),
        ];

        expect(generateGroupSummary(messages)).toBe([
            'toolGroup.editedFiles:1',
            'toolGroup.readFiles:1',
            'toolGroup.ranCommands:1',
            'toolGroup.searched:1',
            'toolGroup.ranTasks:1',
        ].join(', '));
    });

    it('stores grouped tools in chronological render order', () => {
        const messages: Message[] = [
            {
                kind: 'agent-text',
                id: 'agent-after-tools',
                localId: null,
                createdAt: 5,
                text: 'done',
            },
            toolMessage('tool-latest', 4),
            toolMessage('tool-middle', 3),
            toolMessage('tool-earliest', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run tools',
            },
        ];

        const group = groupToolCallsForDisplay(messages, true).find((item) => item.type === 'tool-group');

        expect(group?.messages.map((message) => message.id)).toEqual([
            'tool-earliest',
            'tool-middle',
            'tool-latest',
        ]);
    });

    it('groups only adjacent tool calls between text messages', () => {
        const messages: Message[] = [
            {
                kind: 'agent-text',
                id: 'agent-final',
                localId: null,
                createdAt: 7,
                text: 'done',
            },
            toolMessage('tool-4', 6),
            toolMessage('tool-3', 5),
            {
                kind: 'agent-text',
                id: 'agent-middle',
                localId: null,
                createdAt: 4,
                text: 'next step',
            },
            toolMessage('tool-2', 3),
            toolMessage('tool-1', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run tools',
            },
        ];

        const groups = groupToolCallsForDisplay(messages, true).filter((item) => item.type === 'tool-group');

        expect(groups).toHaveLength(2);
        expect(groups[0]?.messages.map((message) => message.id)).toEqual(['tool-3', 'tool-4']);
        expect(groups[1]?.messages.map((message) => message.id)).toEqual(['tool-1', 'tool-2']);
    });

    it('keeps the final agent message visible and collapses earlier agent work', () => {
        const messages: Message[] = [
            {
                kind: 'agent-text',
                id: 'agent-final',
                localId: null,
                createdAt: 5,
                text: 'done',
            },
            toolMessage('tool-latest', 4),
            {
                kind: 'agent-text',
                id: 'agent-progress',
                localId: null,
                createdAt: 3,
                text: 'checking',
            },
            toolMessage('tool-earliest', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run tools',
            },
        ];

        const items = groupMessagesForDisplay(messages, true);

        expect(items.map((item) => item.type)).toEqual(['message', 'agent-work-group', 'message']);
        expect(items[0]).toMatchObject({ type: 'message', id: 'agent-final' });
        expect(items[1]).toMatchObject({ type: 'agent-work-group', id: 'work-tool-earliest' });
        if (items[1].type !== 'agent-work-group') {
            throw new Error('Expected an agent work group');
        }
        expect(items[1].messages.map((message) => message.id)).toEqual([
            'tool-latest',
            'agent-progress',
            'tool-earliest',
        ]);
    });

    it('does not mark completed agent work as running when a hidden tool is stale', () => {
        const messages: Message[] = [
            {
                kind: 'agent-text',
                id: 'agent-final',
                localId: null,
                createdAt: 5,
                text: 'done',
            },
            toolMessage('tool-stale-running', 4, { state: 'running' }),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run tools',
            },
        ];

        const items = groupMessagesForDisplay(messages, true);
        const group = items.find((item) => item.type === 'agent-work-group');

        expect(group).toMatchObject({
            type: 'agent-work-group',
            hasRunning: false,
            completedAt: 5,
        });
    });

    it('does not collapse the current turn while the agent is still working', () => {
        const messages: Message[] = [
            {
                kind: 'agent-text',
                id: 'agent-streaming',
                localId: null,
                createdAt: 5,
                text: 'still working',
            },
            toolMessage('tool-latest', 4),
            {
                kind: 'agent-text',
                id: 'agent-progress',
                localId: null,
                createdAt: 3,
                text: 'checking',
            },
            toolMessage('tool-earliest', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run tools',
            },
        ];

        const items = groupMessagesForDisplay(messages, true, { collapseCurrentTurn: false });

        expect(items.map((item) => item.type)).toEqual([
            'message',
            'message',
            'message',
            'message',
            'message',
        ]);
        expect(items.map((item) => item.id)).toEqual([
            'agent-streaming',
            'tool-latest',
            'agent-progress',
            'tool-earliest',
            'user',
        ]);
    });

    it('keeps adjacent current-turn tools separate while the agent is working', () => {
        const messages: Message[] = [
            {
                kind: 'agent-text',
                id: 'agent-streaming',
                localId: null,
                createdAt: 5,
                text: 'still working',
            },
            toolMessage('tool-latest', 4),
            toolMessage('tool-earliest', 3),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run tools',
            },
        ];

        const items = groupMessagesForDisplay(messages, true, { collapseCurrentTurn: false });

        expect(items.map((item) => item.type)).toEqual(['message', 'message', 'message', 'message']);
        expect(items.map((item) => item.id)).toEqual([
            'agent-streaming',
            'tool-latest',
            'tool-earliest',
            'user',
        ]);
    });

    it('marks a tool group when it contains a pending permission', () => {
        const messages: Message[] = [
            toolMessage('tool-latest', 3, { pendingPermission: true }),
            toolMessage('tool-earliest', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run tools',
            },
        ];

        const group = groupMessagesForDisplay(messages, true).find((item) => item.type === 'tool-group');

        expect(group).toMatchObject({
            type: 'tool-group',
            id: 'group-tool-earliest',
            hasPendingPermission: true,
        });
    });

    it('does not collapse a single standalone tool call into a tool group', () => {
        const messages: Message[] = [
            toolMessage('tool-only', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run one tool',
            },
        ];

        const items = groupMessagesForDisplay(messages, true);

        expect(items.map((item) => item.type)).toEqual(['message', 'message']);
        expect(items[0]).toMatchObject({ type: 'message', id: 'tool-only' });
    });

    it('keeps interactive questions expanded and out of tool groups', () => {
        const messages: Message[] = [
            toolMessage('tool-latest', 4),
            namedToolMessage('question', 'request_user_input', 3),
            toolMessage('tool-earliest', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run tools',
            },
        ];

        const items = groupToolCallsForDisplay(messages, true, { groupSingleToolCalls: true });

        expect(items.map(item => item.id)).toEqual([
            'group-tool-latest',
            'question',
            'group-tool-earliest',
            'user',
        ]);
        expect(items[1]).toMatchObject({ type: 'message', id: 'question' });
    });

    it('keeps an answered interactive question out of collapsed agent work', () => {
        const messages: Message[] = [
            {
                kind: 'agent-text',
                id: 'agent-final',
                localId: null,
                createdAt: 5,
                text: 'done',
            },
            toolMessage('tool-latest', 4),
            namedToolMessage('question', 'request_user_input', 3),
            toolMessage('tool-earliest', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run tools',
            },
        ];

        const items = groupMessagesForDisplay(messages, true);

        expect(items.some(item => item.id === 'question' && item.type === 'message')).toBe(true);
        const workGroup = items.find(item => item.type === 'agent-work-group');
        expect(workGroup?.messages.some(message => message.id === 'question')).toBe(false);
    });

    it('hides Claude Skill tool calls from the display list', () => {
        const messages: Message[] = [
            {
                kind: 'agent-text',
                id: 'agent-final',
                localId: null,
                createdAt: 3,
                text: 'done',
            },
            namedToolMessage('skill-tool', 'Skill', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run skill',
            },
        ];

        const items = groupMessagesForDisplay(messages, true);

        expect(items.map((item) => item.id)).toEqual(['agent-final', 'user']);
    });

    it('can collapse single standalone tool calls for nested work details', () => {
        const messages: Message[] = [
            toolMessage('tool-only', 2),
            {
                kind: 'user-text',
                id: 'user',
                localId: null,
                createdAt: 1,
                text: 'run one tool',
            },
        ];

        const items = groupToolCallsForDisplay(messages, true, { groupSingleToolCalls: true });

        expect(items.map((item) => item.type)).toEqual(['tool-group', 'message']);
        expect(items[0]).toMatchObject({
            type: 'tool-group',
            id: 'group-tool-only',
            hasPendingPermission: false,
        });
        if (items[0].type !== 'tool-group') {
            throw new Error('Expected a tool group');
        }
        expect(items[0].messages.map((message) => message.id)).toEqual(['tool-only']);
    });

    it('keeps Antigravity call_mcp_tool worker dispatches ungrouped in assign-only turns while grouping spawn_worker into the turn timeline', () => {
        const spawn: ToolCallMessage = {
            ...toolMessage('spawn', 2),
            tool: {
                ...toolMessage('spawn', 2).tool,
                name: 'call_mcp_tool',
                input: { ServerName: 'lmc', ToolName: 'spawn_worker', Arguments: { duty: '前端' } },
            },
        };
        const assign: ToolCallMessage = {
            ...toolMessage('assign', 3),
            tool: {
                ...toolMessage('assign', 3).tool,
                name: 'call_mcp_tool',
                input: { ServerName: 'lmc', ToolName: 'assign_task', Arguments: { id: 'task-1', sessionId: 'w1', goal: 'Build UI' } },
            },
        };
        const answer: Message = { kind: 'agent-text', id: 'answer', localId: null, createdAt: 4, text: 'Dispatched' };
        const user: Message = { kind: 'user-text', id: 'user', localId: null, createdAt: 1, text: 'Do UI' };

        const assignOnlyItems = groupMessagesForDisplay([answer, assign, user], true, { timelineCurrentTurn: true });
        expect(assignOnlyItems.map((item) => ({ type: item.type, id: item.id }))).toEqual([
            { type: 'message', id: 'answer' },
            { type: 'message', id: 'assign' },
            { type: 'message', id: 'user' },
        ]);

        const withSpawnItems = groupMessagesForDisplay([answer, assign, spawn, user], true, { timelineCurrentTurn: true });
        expect(withSpawnItems.map((item) => ({ type: item.type, id: item.id }))).toEqual([
            { type: 'message', id: 'answer' },
            { type: 'agent-work-group', id: 'work-spawn' },
            { type: 'message', id: 'user' },
        ]);
    });

    it('absorbs matched worker report mails into the Hub turn without rendering an external card or splitting the turn', () => {
        const user: Message = { kind: 'user-text', id: 'user', localId: null, createdAt: 1, text: 'test worker card' };
        const spawn: ToolCallMessage = {
            ...toolMessage('spawn', 2),
            tool: {
                ...toolMessage('spawn', 2).tool,
                name: 'call_mcp_tool',
                input: { ServerName: 'lmc', ToolName: 'spawn_worker', Arguments: { duty: '核验' } },
            },
        };
        const assign: ToolCallMessage = {
            ...toolMessage('assign', 3),
            tool: {
                ...toolMessage('assign', 3).tool,
                name: 'call_mcp_tool',
                input: { ServerName: 'lmc', ToolName: 'assign_task', Arguments: { id: 'card-1', attempt: 1, sessionId: 'w1', goal: 'Check card' } },
            },
        };
        const awaitCall: ToolCallMessage = {
            ...toolMessage('await', 4),
            tool: {
                ...toolMessage('await', 4).tool,
                name: 'call_mcp_tool',
                input: { ServerName: 'lmc', ToolName: 'await_report', Arguments: { id: 'card-1' } },
            },
        };
        const workerReportMail: Message = {
            kind: 'user-text',
            id: 'worker-report-mail',
            localId: null,
            createdAt: 5,
            text: '[from your worker · MacMini · Antigravity · 【核验】]\nThis is your worker session (w1) reporting.\n\n[report card-1 · attempt 1 · done]\nsummary  6/6 passed',
        };
        const reviewCall: ToolCallMessage = {
            ...toolMessage('review', 6),
            tool: {
                ...toolMessage('review', 6).tool,
                name: 'call_mcp_tool',
                input: { ServerName: 'lmc', ToolName: 'review_report', Arguments: { id: 'card-1', verdict: 'accepted' } },
            },
        };
        const answer: Message = { kind: 'agent-text', id: 'answer', localId: null, createdAt: 7, text: 'All verified and accepted.' };
        const orphanReport: Message = {
            kind: 'user-text',
            id: 'orphan-report-mail',
            localId: null,
            createdAt: 0,
            text: '[from your worker · MacMini · Antigravity · 【旧任务】]\nThis is your worker session (w0) reporting.\n\n[report old-task · attempt 1 · done]\nsummary  Older report without loaded dispatch card',
        };

        const newestFirst: Message[] = [answer, reviewCall, workerReportMail, awaitCall, assign, spawn, user, orphanReport];
        const grouped = groupMessagesForDisplay(newestFirst, true, { timelineCurrentTurn: true });
        expect(grouped.map((item) => ({ type: item.type, id: item.id }))).toEqual([
            { type: 'message', id: 'answer' },
            { type: 'agent-work-group', id: 'work-spawn' },
            { type: 'message', id: 'user' },
            { type: 'message', id: 'orphan-report-mail' },
        ]);
        const workGroup = grouped.find((item) => item.type === 'agent-work-group');
        expect(workGroup?.messages.map((m) => m.id)).toEqual(['review', 'await', 'assign', 'spawn']);

        // Even when tool grouping is disabled, matched worker reports stay inside the execution unit card.
        const ungrouped = groupMessagesForDisplay(newestFirst, false);
        expect(ungrouped.map((item) => item.id)).not.toContain('worker-report-mail');
        expect(ungrouped.map((item) => item.id)).toContain('orphan-report-mail');
    });

    it('starts a new turn when an absorbed worker report wakes the Hub after a yielded reply', () => {
        const receipt: Message = { kind: 'user-text', id: 'receipt', localId: null, createdAt: 1, text: 'specialist receipt' };
        const assign: ToolCallMessage = {
            ...toolMessage('assign-1', 2),
            tool: {
                ...toolMessage('assign-1', 2).tool,
                name: 'call_mcp_tool',
                input: { ServerName: 'lmc', ToolName: 'assign_task', Arguments: { id: 'task-1', attempt: 1, sessionId: 'w1', goal: 'Review' } },
            },
        };
        const yieldedReply: Message = { kind: 'agent-text', id: 'reply-1', localId: null, createdAt: 3, text: '收到历史专员回执，等 CR 回传。' };
        const workerWakeup: Message = {
            kind: 'user-text',
            id: 'worker-wakeup',
            localId: null,
            createdAt: 10,
            text: '[from your worker · MacMini · Claude · 【cr】]\nThis is your worker session (w1) reporting.\n\n[report task-1 · attempt 1 · done]\nsummary  ACCEPTED',
        };
        const liveThinking: Message = { kind: 'agent-text', id: 'think-2', localId: null, createdAt: 11, text: 'Reviewing worker report', isThinking: true };
        const liveTool: ToolCallMessage = {
            ...toolMessage('live-tool', 12),
            tool: { ...toolMessage('live-tool', 12).tool, state: 'running', completedAt: null },
        };

        const newestFirst: Message[] = [liveTool, liveThinking, workerWakeup, yieldedReply, assign, receipt];
        const grouped = groupMessagesForDisplay(newestFirst, true, { collapseCurrentTurn: false, timelineCurrentTurn: true });

        // The live turn (work-live-tool + think-2) must stay strictly AFTER reply-1,
        // never swallowing the yielded reply into turn 0's execution group.
        expect(grouped.map((item) => ({ type: item.type, id: item.id }))).toEqual([
            { type: 'agent-work-group', id: 'work-live-tool' },
            { type: 'message', id: 'think-2' },
            { type: 'message', id: 'reply-1' },
            { type: 'message', id: 'assign-1' },
            { type: 'message', id: 'receipt' },
        ]);
        const liveGroup = grouped.find((item) => item.id === 'work-live-tool');
        expect(liveGroup && liveGroup.type === 'agent-work-group' ? liveGroup.messages.map((m) => m.id) : []).toEqual(['live-tool']);
    });
});

describe('user attachments share their prompt bubble', () => {
    const file = (id: string, createdAt: number, input: Record<string, unknown> = {}, meta?: Record<string, unknown>): Message => ({
        ...namedToolMessage(id, 'file', createdAt),
        tool: { ...namedToolMessage(id, 'file', createdAt).tool, input: { ref: `ref-${id}`, name: `${id}.png`, ...input } },
        ...(meta ? { meta } : {}),
    } as Message);
    const prompt = (id: string, createdAt: number, text: string, meta?: Record<string, unknown>): Message => ({
        kind: 'user-text', id, localId: id, createdAt, text, ...(meta ? { meta } : {}),
    } as Message);
    const reply = (id: string, createdAt: number): Message => ({ kind: 'agent-text', id, localId: null, createdAt, text: id });
    /** Newest-first input, summarised as `id(attached,…)`. */
    const shape = (messages: Message[], enabled = true) => groupMessagesForDisplay(messages, enabled).map((item) => (
        item.type === 'message' && item.attachedFiles ? `${item.id}(${item.attachedFiles.map((f) => f.id).join(',')})` : item.id
    ));

    it.each([true, false])('merges images and files in send order (grouping=%s)', (enabled) => {
        expect(shape([prompt('p', 5, 'look'), file('a', 4)], enabled)).toEqual(['p(a)']);
        expect(shape([prompt('p', 5, 'look'), file('c', 4, { name: 'c.pdf' }), file('b', 3), file('a', 2), reply('old', 1)], enabled))
            .toEqual(['p(a,b,c)', 'old']);
    });

    it('merges into attachment-only, goal and command prompts', () => {
        expect(shape([prompt('p', 5, ''), file('a', 4)])).toEqual(['p(a)']);
        expect(shape([prompt('p', 5, '<command-name>/review</command-name>\n<command-args>this</command-args>'), file('a', 4)])).toEqual(['p(a)']);
        expect(shape([prompt('p', 5, 'queued', { queueKey: 'k' }), file('a', 4, {}, { queueKey: 'k' })])).toEqual(['p(a)']);
    });

    it('keeps the attached array stable while a reply streams in above it', () => {
        const sent = [prompt('p', 5, 'x'), file('a', 4)];
        const files = (messages: Message[]) => groupMessagesForDisplay(messages).flatMap((item) => (
            item.type === 'message' && item.attachedFiles ? [item.attachedFiles] : []
        ))[0];
        expect(files([reply('streaming', 6), ...sent])).toBe(files(sent));
    });

    it('never absorbs an agent delivery', () => {
        expect(shape([prompt('p', 5, 'thanks'), file('saved', 4, { assetId: '00000000-0000-0000-0000-000000000000' })]))
            .toEqual(['p', 'saved']);
        expect(shape([prompt('p', 5, 'x'), file('a', 4), file('saved', 3, { assetId: 'asset' })])).toEqual(['p(a)', 'saved']);
    });

    it('keeps separate sends apart', () => {
        expect(shape([prompt('p', 5, 'x', { queueKey: 'k2' }), file('a', 4, {}, { queueKey: 'k1' })])).toEqual(['p', 'a']);
        expect(shape([prompt('p', 5, 'x'), file('a', 4, {}, { queueKey: 'k1' })])).toEqual(['p', 'a']);
        expect(shape([prompt('p', 200_000, 'x'), file('a', 4)])).toEqual(['p', 'a']);
        expect(shape([prompt('p', 5, 'x', { actor: { id: '1', name: 'A' } }), file('a', 4, {}, { actor: { id: '2', name: 'B' } })])).toEqual(['p', 'a']);
        expect(shape([prompt('p', 5, 'x'), reply('between', 4), file('a', 3)])).toEqual(['p', 'between', 'a']);
        expect(shape([prompt('p', 5, '<local-command-caveat>c</local-command-caveat>'), file('a', 4)])).toEqual(['p', 'a']);
        expect(shape([prompt('p', 5, '/compact'), file('a', 4)])).toEqual(['p', 'a']);
    });
});

describe('cards of their own', () => {
    const answer = { kind: 'agent-text', id: 'answer', localId: null, createdAt: 9, text: 'Done' } as Message;
    const call = (name: string, tool: Partial<ToolCallMessage['tool']>): ToolCallMessage => {
        const message = namedToolMessage('card', name, 5);
        return { ...message, tool: { ...message.tool, ...tool } };
    };
    const grouped = (message: Message) => groupMessagesForDisplay([answer, toolMessage('t2', 6), message, toolMessage('t1', 4)], true, { timelineCurrentTurn: true })
        .flatMap((item) => (item.type === 'agent-work-group' ? item.messages.map(({ id }) => id) : []));

    it('groups around a generated picture without ever reading its result', () => {
        const read = vi.fn();
        const picture = call('imagegen', {});
        Object.defineProperty(picture.tool, 'result', { get: read, enumerable: true });
        expect(grouped(picture)).not.toContain('card');
        expect(read).not.toHaveBeenCalled();
    });

    it('keeps a dispatch that waits for permission among the tools, where the request is shown', () => {
        const input = { action: 'dispatch', title: 'Analyze' };
        expect(grouped(call('team_specialist', { input }))).not.toContain('card');
        expect(grouped(call('team_specialist', { input, permission: { id: 'p', status: 'pending' } }))).toContain('card');
    });
});

describe('one thinking card per turn', () => {
    const user = (id: string, createdAt: number): Message => ({ kind: 'user-text', id, localId: null, createdAt, text: id });
    const says = (id: string, createdAt: number): Message => ({ kind: 'agent-text', id, localId: null, createdAt, text: id });
    const thinks = (id: string, createdAt: number, text = `*${id}*`): Message => ({ kind: 'agent-text', id, localId: null, createdAt, text, isThinking: true });
    const reasons = (id: string, createdAt: number): ToolCallMessage => {
        const message = namedToolMessage(id, 'CodexReasoning', createdAt);
        return { ...message, tool: { ...message.tool, result: { content: id } } };
    };
    const thinkingOf = (items: ReturnType<typeof groupMessagesForDisplay>) =>
        items.flatMap((item) => (item.type === 'message' && item.thinking ? [[item.id, item.thinking.map((m) => m.id)]] : []));
    // Newest first: think, tool, think, tool, reasoning tool, answer.
    const turn = [says('answer', 8), reasons('r1', 7), toolMessage('b2', 6), thinks('t2', 5), toolMessage('b1', 4), thinks('t1', 3), user('prompt', 2)];

    it.each([
        ['finished timeline', true, { timelineCurrentTurn: true }, ['answer', 'work-b1', 't1', 'prompt']],
        ['live timeline', true, { timelineCurrentTurn: true, collapseCurrentTurn: false }, ['work-b1', 't1', 'prompt']],
        ['folded work', true, {}, ['answer', 'work-b1', 't1', 'prompt']],
        ['grouping off', false, {}, ['answer', 'b2', 'b1', 't1', 'prompt']],
    ])('merges interleaved thinking: %s', (_name, enabled, options, ids) => {
        const items = groupMessagesForDisplay(turn, enabled, options);
        expect(items.map((item) => item.id)).toEqual(ids);
        expect(thinkingOf(items)).toEqual([['t1', ['t1', 't2', 'r1']]]);
    });

    it('sits above the work even when the first tool ran before the first thought', () => {
        const items = groupMessagesForDisplay([says('answer', 5), thinks('t1', 4), toolMessage('b1', 3), user('prompt', 2)], true, { timelineCurrentTurn: true });
        expect(items.map((item) => item.id)).toEqual(['answer', 'work-b1', 't1', 'prompt']);
    });

    it.each([true, false])('names the live card from the newest turn only (grouping %s)', (enabled) => {
        const live = (messages: Message[]) => latestTurnThinkingId(groupMessagesForDisplay(messages, enabled, { timelineCurrentTurn: true, collapseCurrentTurn: false }));
        expect(live(turn)).toBe('t1');
        expect(live([user('next', 9), ...turn])).toBeNull();
        expect(live([toolMessage('b9', 10), user('next', 9), ...turn])).toBeNull();
    });

    it('does not split a run of tools', () => {
        const items = groupMessagesForDisplay([toolMessage('b2', 5), thinks('t1', 4), toolMessage('b1', 3), user('prompt', 2)], true);
        expect(items.map((item) => item.id)).toEqual(['t1', 'group-b1', 'prompt']);
        expect(items[1]).toMatchObject({ messages: [{ id: 'b1' }, { id: 'b2' }] });
    });

    it.each([true, false])('keeps turns apart (grouping %s)', (enabled) => {
        const items = groupMessagesForDisplay([...turn, says('old answer', 1), thinks('o2', 0), toolMessage('b0', -1), thinks('o1', -2), user('old prompt', -3)], enabled, { timelineCurrentTurn: true });
        expect(thinkingOf(items)).toEqual([['t1', ['t1', 't2', 'r1']], ['o1', ['o1', 'o2']]]);
        expect(items.at(-1)).toMatchObject({ id: 'old prompt' });
    });

    it('keeps its id as thoughts arrive and its array while nothing changes', () => {
        const of = (messages: Message[]) => groupMessagesForDisplay(messages, true, { timelineCurrentTurn: true, collapseCurrentTurn: false }).find((item) => item.type === 'message' && item.thinking) as any;
        const early = of(turn.slice(5));
        const later = of(turn);
        expect([early.id, later.id]).toEqual(['t1', 't1']);
        expect(of([...turn]).thinking).toBe(later.thinking);
        const streamed = of(turn.map((m) => (m.id === 't2' ? thinks('t2', 5, '*more*') : m)));
        expect(streamed.thinking).not.toBe(later.thinking);
    });

    describe.each(['CodexReasoning', 'GeminiReasoning', 'think', 'thinking'])('a %s call waiting for a decision', (name) => {
        const asks = (status: 'pending' | 'denied' | 'canceled' | 'approved'): ToolCallMessage => {
            const message = namedToolMessage('ask', name, 6);
            return { ...message, tool: { ...message.tool, state: 'running', result: { content: 'Plan' }, permission: { id: 'p', status } } };
        };
        it.each([
            ['live timeline', true, { timelineCurrentTurn: true, collapseCurrentTurn: false }],
            ['finished timeline', true, { timelineCurrentTurn: true }],
            ['folded work', true, {}],
            ['no folding', true, { collapseCurrentTurn: false }],
            ['grouping off', false, {}],
        ])('stays a standalone tool message for PermissionFooter: %s', (_mode, enabled, options) => {
            const show = (status: Parameters<typeof asks>[0]) => {
                const items = groupMessagesForDisplay([says('answer', 8), asks(status), toolMessage('b1', 5), thinks('t1', 4), user('prompt', 2)], enabled, options);
                const standaloneIds = items.flatMap((item) => (item.type === 'message' && !item.thinking ? [item.message.id] : []));
                const groupedIds = items.flatMap((item) => (item.type !== 'message' ? item.messages.map((m) => m.id) : []));
                return { standaloneIds, groupedIds, thinking: thinkingOf(items) };
            };
            for (const status of ['pending', 'denied', 'canceled'] as const) {
                const { standaloneIds, groupedIds, thinking } = show(status);
                expect(standaloneIds.filter((id) => id === 'ask'), status).toHaveLength(1);
                expect(groupedIds, status).not.toContain('ask');
                expect(thinking, status).toEqual([['t1', ['t1']]]);
            }
            expect(show('approved').thinking).toEqual([['t1', ['t1', 'ask']]]);
        });
    });

    it.each([true, false])('does not read old thoughts again while the tail streams (grouping %s)', (enabled) => {
        const reads = { r1: 0, blank: 0 };
        const counted = (id: 'r1' | 'blank', createdAt: number, content: string): ToolCallMessage => {
            const message = reasons(id, createdAt);
            return { ...message, tool: { ...message.tool, result: { get content() { reads[id]++; return content; } } } };
        };
        const history = [counted('blank', 4, ''), counted('r1', 3, 'Plan'), user('prompt', 2)];
        const show = (tail: string) => thinkingOf(groupMessagesForDisplay([thinks('tail', 5, tail), ...history], enabled, { timelineCurrentTurn: true, collapseCurrentTurn: false }));
        expect(show('*a*')).toEqual([['r1', ['r1', 'tail']]]);
        const afterFirst = { ...reads };
        for (const tail of ['*ab*', '*abc*', '*abcd*']) show(tail);
        expect(reads).toEqual(afterFirst);
    });

    it.each([true, false])('leaves out thinking with nothing to read (grouping %s)', (enabled) => {
        const items = groupMessagesForDisplay([says('answer', 5), thinks('blank', 4, '**'), user('prompt', 2)], enabled);
        expect(items.map((item) => item.id)).toEqual(['answer', 'prompt']);
    });
});

it('requires visible prose after the final tool before showing delivery', () => {
    const answer = (text: string, createdAt: number): Message => ({ kind: 'agent-text', id: 'answer', localId: null, createdAt, text });
    const hasAnswer = (messages: Message[]) => {
        const group = groupMessagesForDisplay(messages, true, { timelineCurrentTurn: true }).find(m => m.type === 'agent-work-group');
        expect(group).toBeDefined();
        return group?.type === 'agent-work-group' && group.hasFinalAnswer;
    };
    const tools = [toolMessage('second', 4), toolMessage('first', 1)];
    expect(hasAnswer(tools)).toBe(false);
    expect(hasAnswer([answer('\n', 6), ...tools])).toBe(false);
    expect(hasAnswer([tools[0], answer('still working', 3), tools[1]])).toBe(false);
    expect(hasAnswer([answer('final answer', 6), ...tools])).toBe(true);
});
