import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { buildBranchContextPrompt } from './messageBranch';

describe('buildBranchContextPrompt', () => {
    it('stops exactly at the target historical message and excludes later turns', () => {
        const newestFirst: Message[] = [
            { kind: 'agent-text', id: 'a3', localId: null, createdAt: 60, text: 'Future branch B', isThinking: false },
            { kind: 'user-text', id: 'u3', localId: null, createdAt: 50, text: 'Try B' },
            { kind: 'agent-text', id: 'a2', localId: null, createdAt: 40, text: 'Checkpoint answer', isThinking: false },
            { kind: 'user-text', id: 'u2', localId: null, createdAt: 30, text: 'Refine plan' },
            { kind: 'agent-text', id: 'a1', localId: null, createdAt: 20, text: 'Hidden thought', isThinking: true },
            { kind: 'user-text', id: 'u1', localId: null, createdAt: 10, text: 'Start task' },
        ];

        const res = buildBranchContextPrompt('Architecture', newestFirst, 'a2');
        expect(res.includedTurns).toBe(3);
        expect(res.truncated).toBe(false);
        expect(res.prompt).toContain('Start task');
        expect(res.prompt).toContain('Checkpoint answer');
        expect(res.prompt).not.toContain('Hidden thought');
        expect(res.prompt).not.toContain('Try B');
        expect(res.prompt).not.toContain('Future branch B');
    });

    it('truncates oldest messages first when exceeding budget', () => {
        const msgs: Message[] = [
            { kind: 'user-text', id: 'u1', localId: null, createdAt: 10, text: 'A'.repeat(400) },
            { kind: 'agent-text', id: 'a1', localId: null, createdAt: 20, text: 'B'.repeat(400), isThinking: false },
            { kind: 'user-text', id: 'u2', localId: null, createdAt: 30, text: 'KEEP_ME' },
        ];
        const res = buildBranchContextPrompt('Long', msgs, 'u2', 500);
        expect(res.truncated).toBe(true);
        expect(res.prompt).toContain('KEEP_ME');
    });
});
