import { describe, expect, it } from 'vitest';
import type { Message, ToolCallMessage } from '@/sync/typesMessage';
import { isStandaloneOrchestrationToolCall } from '@/utils/lmc/orchestrationTools';
import { buildHubWorkerCardIndex } from './hubWorkerCardIndex';

function makeToolCall(
    id: string,
    createdAt: number,
    name: string,
    input: unknown,
    options: { state?: ToolCallMessage['tool']['state']; result?: unknown; completedAt?: number | null } = {},
): ToolCallMessage {
    const state = options.state ?? 'completed';
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt,
        children: [],
        tool: {
            name,
            state,
            input,
            result: options.result,
            createdAt,
            startedAt: createdAt,
            completedAt: options.completedAt === undefined ? (state === 'running' ? null : createdAt + 100) : options.completedAt,
            description: null,
        },
    };
}

describe('buildHubWorkerCardIndex', () => {
    it('returns empty index when a session has no outgoing task dispatches (e.g. Worker session)', () => {
        const messages: Message[] = ([
            {
                kind: 'user-text' as const,
                id: 'hub-task',
                localId: null,
                createdAt: 100,
                text: '[from your hub · MacMini · Antigravity · Hub]\nThis is your hub session (h1).\n\n[task t1 · attempt 1]\ngoal  Verify UI',
            },
            makeToolCall('worker-report', 200, 'mcp__lmc__report_task', {
                id: 't1',
                status: 'done',
                summary: 'All good',
            }),
        ] as Message[]).reverse();

        const index = buildHubWorkerCardIndex(messages);
        expect(index.byDispatchMessageId.size).toBe(0);
        expect(index.absorbedMessageIds.size).toBe(0);
    });

    it('absorbs matching worker report mails and attaches review_report verdict to the dispatch card', () => {
        const assign = makeToolCall('assign-1', 1000, 'call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'assign_task',
            Arguments: {
                id: 'card-visual-smoke-1',
                attempt: 1,
                sessionId: 'w1',
                goal: 'Verify inline TurnTimeline checklist',
            },
        });
        const awaitCall = makeToolCall('await-1', 1500, 'call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'await_report',
            Arguments: { id: 'card-visual-smoke-1' },
            }, {
            result: 'Report arrived for card-visual-smoke-1 (attempt 1, done).\n\n[report card-visual-smoke-1 · attempt 1 · done]\nsummary  From await fallback',
        });
        const workerReportMail: Message = {
            kind: 'user-text',
            id: 'mail-report-1',
            localId: null,
            createdAt: 2000,
            text: [
                '[from your worker · MacMini · Antigravity · 【核验】卡片视觉测试]',
                'This is your worker session (w1) reporting. Review it against the task\'s acceptance criteria.',
                '',
                '[report card-visual-smoke-1 · attempt 1 · done]',
                'summary       Verified TurnTimeline inline mount and 6/6 tests passed.',
                'verification  npx vitest run liveSteps.test.ts -> 6 passed',
                'model         gemini-4-carbon · low',
            ].join('\n'),
        };
        const reviewCall = makeToolCall('review-1', 2500, 'call_mcp_tool', {
            ServerName: 'lmc',
            ToolName: 'review_report',
            Arguments: {
                id: 'card-visual-smoke-1',
                verdict: 'accepted',
                reasons: 'Verified read-only check completed cleanly.',
            },
        }, {
            result: 'accepted card-visual-smoke-1 attempt 1 (checks passed, by the hub\'s judgement)\nClosed.',
        });

        // Newest-first transcript order.
        const index = buildHubWorkerCardIndex([reviewCall, workerReportMail, awaitCall, assign]);
        expect(index.absorbedMessageIds.has('mail-report-1')).toBe(true);
        expect(index.absorbedMessageIds.has('assign-1')).toBe(false);
        expect(index.absorbedMessageIds.has('review-1')).toBe(false);

        const card = index.byDispatchMessageId.get('assign-1');
        expect(card).toBeDefined();
        expect(card!.reports).toHaveLength(1);
        expect(card!.reports[0].fromAwaitResult).toBeUndefined();
        expect(card!.reports[0]).toMatchObject({
            messageId: 'mail-report-1',
            senderId: 'w1',
            envelope: {
                kind: 'report',
                id: 'card-visual-smoke-1',
                attempt: 1,
                status: 'done',
                fields: {
                    summary: 'Verified TurnTimeline inline mount and 6/6 tests passed.',
                    verification: 'npx vitest run liveSteps.test.ts -> 6 passed',
                    model: 'gemini-4-carbon · low',
                },
            },
        });
        expect(card!.reviews).toHaveLength(1);
        expect(card!.reviews[0]).toMatchObject({
            messageId: 'review-1',
            verdict: 'accepted',
            attempt: 1,
            assessment: 'checks passed, by the hub\'s judgement',
            reasons: 'Verified read-only check completed cleanly.',
        });
    });

    it('routes multi-attempt reports and reviews to the exact attempt card and leaves unmatched reports standalone', () => {
        const assign1 = makeToolCall('a1', 100, 'assign_task', { id: 't1', attempt: 1, sessionId: 'w1', goal: 'First try' });
        const report1: Message = {
            kind: 'user-text',
            id: 'r1',
            localId: null,
            createdAt: 200,
            text: '[from your worker · MacMini · Codex · 【前端】]\nThis is your worker session (w1) reporting.\n\n[report t1 · attempt 1 · done]\nsummary  First attempt output',
        };
        const review1 = makeToolCall('rev1', 300, 'send_to_session', {
            sessionId: 'w1',
            text: '[review t1 · attempt 1 · rejected]\nsummary  Needs polish\nreasons  Fix padding',
        });
        const assign2 = makeToolCall('a2', 400, 'assign_task', { id: 't1', attempt: 2, sessionId: 'w1', goal: 'Second try' });
        const report2: Message = {
            kind: 'user-text',
            id: 'r2',
            localId: null,
            createdAt: 500,
            text: '[from your worker · MacMini · Codex · 【前端】]\nThis is your worker session (w1) reporting.\n\n[report t1 · attempt 2 · done]\nsummary  Second attempt clean',
        };
        const orphanReport: Message = {
            kind: 'user-text',
            id: 'r-orphan',
            localId: null,
            createdAt: 600,
            text: '[from your worker · MacMini · Codex · 【前端】]\nThis is your worker session (w1) reporting.\n\n[report older-task · attempt 1 · blocked]\nblocked  Quota reached',
        };

        const index = buildHubWorkerCardIndex([orphanReport, report2, assign2, review1, report1, assign1]);
        expect(index.absorbedMessageIds.has('r1')).toBe(true);
        expect(index.absorbedMessageIds.has('rev1')).toBe(true);
        expect(index.absorbedMessageIds.has('r2')).toBe(true);
        // Orphan report without a loaded dispatch card stays standalone.
        expect(index.absorbedMessageIds.has('r-orphan')).toBe(false);

        const c1 = index.byDispatchMessageId.get('a1')!;
        const c2 = index.byDispatchMessageId.get('a2')!;
        expect(c1.nextDispatchAt).toBe(400);
        expect(c1.reports.map((r) => r.messageId)).toEqual(['r1']);
        expect(c1.reviews.map((r) => ({ id: r.messageId, verdict: r.verdict }))).toEqual([{ id: 'rev1', verdict: 'rejected' }]);
        expect(c2.reports.map((r) => r.messageId)).toEqual(['r2']);
        expect(c2.reviews).toHaveLength(0);
    });

    it('falls back to await_report tool output when no direct report mail message is present', () => {
        const assign = makeToolCall('a1', 100, 'assign_task', { id: 't2', sessionId: 'w2', goal: 'Check logs' });
        const awaitCall = makeToolCall('aw1', 200, 'await_report', { id: 't2' }, {
            result: [
                'Report arrived for t2 (attempt 1, done). Review it now with review_report.',
                '',
                '[from your worker · MacMini · Claude · 【运维】]',
                'This is your worker session (w2) reporting.',
                '',
                '[report t2 · attempt 1 · done]',
                'summary  Logs verified clean',
            ].join('\n'),
        });

        const index = buildHubWorkerCardIndex([awaitCall, assign]);
        const card = index.byDispatchMessageId.get('a1')!;
        expect(card.reports).toHaveLength(1);
        expect(card.reports[0]).toMatchObject({
            messageId: 'aw1',
            fromAwaitResult: true,
            senderId: 'w2',
            envelope: { kind: 'report', id: 't2', attempt: 1, status: 'done', fields: { summary: 'Logs verified clean' } },
        });
    });

    it('absorbs worker freeform mail inside the active task window into the card messages', () => {
        const assign = makeToolCall('a1', 100, 'assign_task', { id: 't3', sessionId: 'w3', goal: 'Run check' });
        const workerNote: Message = {
            kind: 'user-text',
            id: 'note-1',
            localId: null,
            createdAt: 150,
            text: '[from your worker · MacMini · Claude · 【前端】]\nThis is your worker session (w3) reporting.\n\nQuick question: should I update both light and dark themes?',
        };

        const index = buildHubWorkerCardIndex([workerNote, assign]);
        expect(index.absorbedMessageIds.has('note-1')).toBe(true);
        expect(index.byDispatchMessageId.get('a1')!.messages).toEqual([
            {
                messageId: 'note-1',
                direction: 'in',
                body: 'Quick question: should I update both light and dark themes?',
                senderLabel: 'MacMini · Claude · 【前端】',
                createdAt: 150,
            },
        ]);
    });
});

it.each([
    ['assign_task', { id: 'task', sessionId: 'worker' }],
    ['send_to_session', { sessionId: 'worker', text: '[task task · attempt 1]\ngoal  test' }],
    ['report_task', { id: 'task', status: 'done', summary: 'ok' }],
    ['call_mcp_tool', { ServerName: 'lmc', ToolName: 'assign_task', Arguments: { id: 'task', sessionId: 'worker' } }],
] as const)('keeps failed %s in the tool timeline and off the live worker card', (name, input) => {
    const failed = makeToolCall('bad', 200, name, input, { state: 'error', result: 'scope exceeds 1200 characters' });
    const live = makeToolCall('live', 100, 'assign_task', { id: 'task', sessionId: 'worker' });
    expect(isStandaloneOrchestrationToolCall(makeToolCall('ok', 100, name, input))).toBe(true);
    expect(isStandaloneOrchestrationToolCall(failed)).toBe(false);
    const index = buildHubWorkerCardIndex([failed, live]);
    expect([...index.byDispatchMessageId.keys()]).toEqual(['live']);
    expect(index.absorbedMessageIds.has('bad')).toBe(false);
});
