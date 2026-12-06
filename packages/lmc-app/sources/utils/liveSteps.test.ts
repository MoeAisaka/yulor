import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { extractLatestLiveStepChecklist, extractTurnStepChecklist } from './liveSteps';

function stepToolMessage(
    id: string,
    createdAt: number,
    name: string,
    input: any,
    result?: any,
): Message {
    return {
        kind: 'tool-call',
        id,
        localId: null,
        createdAt,
        tool: {
            callId: `call-${id}`,
            name,
            state: 'completed',
            input,
            result,
            createdAt,
            startedAt: createdAt,
            completedAt: createdAt + 5,
            description: null,
        },
        children: [],
    };
}

function userMessage(id: string, createdAt: number, text: string): Message {
    return {
        kind: 'user-text',
        id,
        localId: null,
        createdAt,
        text,
    };
}

describe('extractLatestLiveStepChecklist', () => {
    it('projects the latest Antigravity update_steps tool call when steps are in progress', () => {
        const messages: Message[] = [
            userMessage('u1', 100, 'Implement features'),
            stepToolMessage('t1', 200, 'default_api:update_steps', {
                steps: [
                    { title: 'Inspect RPCs', status: 'in_progress' },
                    { title: 'Build UI', status: 'pending' },
                ],
            }),
            stepToolMessage('t2', 300, 'update_steps', {
                steps: [
                    { title: 'Inspect RPCs', status: 'done' },
                    { title: 'Build UI', status: 'in_progress' },
                    { title: 'Verify live', status: 'pending' },
                ],
            }),
        ];

        const checklist = extractLatestLiveStepChecklist(messages);
        expect(checklist).not.toBeNull();
        expect(checklist?.sourceId).toBe('call-t2');
        expect(checklist?.sourceTool).toBe('update_steps');
        expect(checklist?.completedCount).toBe(1);
        expect(checklist?.totalCount).toBe(3);
        expect(checklist?.inProgressStep?.title).toBe('Build UI');
        expect(checklist?.allTerminal).toBe(false);
    });

    it('auto-hides once all steps are done or skipped', () => {
        const messages: Message[] = [
            stepToolMessage('t1', 200, 'update_steps', {
                steps: [
                    { title: 'Inspect RPCs', status: 'done' },
                    { title: 'Optional check', status: 'skipped' },
                ],
            }),
        ];
        expect(extractLatestLiveStepChecklist(messages)).toBeNull();
    });

    it('keeps a failed checklist visible during the current turn, then hides it after a newer user turn settles', () => {
        const failedMsg = stepToolMessage('t1', 200, 'update_steps', {
            steps: [
                { title: 'Step 1', status: 'done' },
                { title: 'Step 2', status: 'failed' },
            ],
        });
        expect(extractLatestLiveStepChecklist([failedMsg])?.hasFailed).toBe(true);
        expect(
            extractLatestLiveStepChecklist([failedMsg, userMessage('u2', 300, 'Try something else')], {
                sessionThinking: false,
            }),
        ).toBeNull();
    });

    it('also supports Claude TodoWrite checklists cleanly', () => {
        const messages: Message[] = [
            stepToolMessage('t1', 200, 'TodoWrite', {
                todos: [
                    { content: 'Write tests', status: 'completed' },
                    { content: 'Ship release', activeForm: 'Shipping release', status: 'in_progress' },
                ],
            }),
        ];
        const checklist = extractLatestLiveStepChecklist(messages);
        expect(checklist?.sourceTool).toBe('TodoWrite');
        expect(checklist?.completedCount).toBe(1);
        expect(checklist?.inProgressStep?.title).toBe('Shipping release');
    });
});

describe('extractTurnStepChecklist', () => {
    it('keeps completed all-done checklists visible for inline per-turn display', () => {
        const messages: Message[] = [
            stepToolMessage('t1', 200, 'update_steps', {
                steps: [
                    { title: 'Inspect flow', status: 'done' },
                    { title: 'Verify live', status: 'in_progress' },
                ],
            }),
            stepToolMessage('t2', 300, 'update_steps', {
                steps: [
                    { title: 'Inspect flow', status: 'done' },
                    { title: 'Verify live', status: 'done' },
                ],
            }),
        ];

        const checklist = extractTurnStepChecklist(messages);
        expect(checklist).not.toBeNull();
        expect(checklist?.sourceId).toBe('call-t2');
        expect(checklist?.completedCount).toBe(2);
        expect(checklist?.totalCount).toBe(2);
        expect(checklist?.allTerminal).toBe(true);
        expect(checklist?.hasFailed).toBe(false);
    });

    it('returns null when a turn has no step checklist tool call', () => {
        expect(extractTurnStepChecklist([userMessage('u1', 100, 'Hello')])).toBeNull();
    });
});
