import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { buildHandoffSummaryPrompt, evaluateContextHealth } from './contextHealth';

describe('contextHealth', () => {
    it('classifies healthy, warn (>=75%), and critical (>=85%)', () => {
        expect(evaluateContextHealth(0, 200_000)).toBeNull();
        expect(evaluateContextHealth(100_000, 200_000)?.level).toBe('healthy');
        expect(evaluateContextHealth(150_000, 200_000)).toMatchObject({ level: 'warn', percent: 75 });
        expect(evaluateContextHealth(172_000, 200_000)).toMatchObject({ level: 'critical', percent: 86 });
    });

    it('builds chronological handoff prompt from newest-first store messages', () => {
        const newestFirst: Message[] = [
            { kind: 'agent-text', id: 'a2', localId: null, createdAt: 40, text: 'Latest answer', isThinking: false },
            { kind: 'user-text', id: 'u2', localId: null, createdAt: 30, text: 'Follow-up question' },
            { kind: 'agent-text', id: 'a1', localId: null, createdAt: 20, text: 'First answer', isThinking: false },
            { kind: 'user-text', id: 'u1', localId: null, createdAt: 10, text: 'Initial goal' },
        ];
        const prompt = buildHandoffSummaryPrompt('Release Prep', newestFirst);
        expect(prompt).toContain('Release Prep');
        expect(prompt.indexOf('Initial goal')).toBeLessThan(prompt.indexOf('Latest answer'));
    });
});
