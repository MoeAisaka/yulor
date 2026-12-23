import { describe, expect, it } from 'vitest';
import type { Message } from '@/sync/typesMessage';
import { analyzeContextAnatomy, buildHandoffSummaryPrompt, evaluateContextHealth } from './contextHealth';

describe('contextHealth', () => {
    it('classifies healthy, warn (>=75%), and critical (>=85%)', () => {
        expect(evaluateContextHealth(0, 200_000)).toBeNull();
        expect(evaluateContextHealth(100_000, 200_000)).toMatchObject({ level: 'healthy', reason: null });
        expect(evaluateContextHealth(150_000, 200_000)).toMatchObject({ level: 'warn', reason: 'capacity', percent: 75 });
        expect(evaluateContextHealth(172_000, 200_000)).toMatchObject({ level: 'critical', reason: 'capacity', percent: 86 });
    });

    it('flags large-window latency slowdowns at >=180k (warn) and >=350k (critical) without affecting 200k models', () => {
        expect(evaluateContextHealth(179_999, 1_000_000)).toMatchObject({ level: 'healthy', reason: null, percent: 18 });
        expect(evaluateContextHealth(180_000, 1_000_000)).toMatchObject({ level: 'warn', reason: 'latency', percent: 18 });
        expect(evaluateContextHealth(350_000, 1_000_000)).toMatchObject({ level: 'critical', reason: 'latency', percent: 35 });
        expect(evaluateContextHealth(850_000, 1_000_000)).toMatchObject({ level: 'critical', reason: 'capacity', percent: 85 });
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

describe('analyzeContextAnatomy', () => {
    const user = (id: string, createdAt: number, text: string): Message => (
        { kind: 'user-text', id, localId: null, createdAt, text }
    );
    const tool = (id: string, createdAt: number, result: string): Message => ({
        kind: 'tool-call', id, localId: null, createdAt, children: [user('child', createdAt, 'x'.repeat(9999))],
        tool: { name: 'Bash', state: 'completed', input: '', createdAt, startedAt: createdAt, completedAt: createdAt, description: null, result },
    });
    const tokens = (anatomy: ReturnType<typeof analyzeContextAnatomy>) =>
        Object.fromEntries(anatomy!.segments.map((s) => [s.key, s.tokens]));
    const used = (anatomy: ReturnType<typeof analyzeContextAnatomy>) =>
        anatomy!.segments.filter((s) => s.key !== 'headroom').reduce((sum, s) => sum + s.tokens, 0);

    it('reconciles the used segments strictly to contextSize', () => {
        const anatomy = analyzeContextAnatomy({
            contextSize: 10_000,
            contextWindow: 200_000,
            cacheRead: 6_000,
            messages: [tool('t', 20, 'y'.repeat(4_000)), user('u', 10, 'a'.repeat(400))],
        });
        expect(tokens(anatomy)).toEqual({ cached: 6_000, conversation: 100, tools: 1_000, other: 2_900, headroom: 190_000 });
        expect(used(anatomy)).toBe(10_000);
        expect(anatomy!.segments.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1, 10);
    });

    it('never lets estimates exceed the uncached budget and counts CJK per character', () => {
        const anatomy = analyzeContextAnatomy({
            contextSize: 1_000,
            contextWindow: 200_000,
            cacheRead: 900,
            messages: [user('old', 1, 'z'.repeat(4_000)), tool('t', 2, '汉'.repeat(60)), user('new', 3, '汉'.repeat(70))],
        });
        expect(tokens(anatomy)).toMatchObject({ cached: 900, conversation: 70, tools: 30, other: 0 });
        expect(used(anatomy)).toBe(1_000);
    });

    it('ignores thinking and everything before a compaction, and clamps oversized cache reads', () => {
        const messages: Message[] = [
            { kind: 'agent-text', id: 'th', localId: null, createdAt: 30, text: 'x'.repeat(400), isThinking: true },
            { kind: 'agent-event', id: 'e', createdAt: 20, event: { type: 'message', message: 'Compaction completed' } },
            user('gone', 10, 'x'.repeat(400)),
        ];
        expect(tokens(analyzeContextAnatomy({ contextSize: 500, contextWindow: 1_000, messages })))
            .toMatchObject({ conversation: 0, tools: 0, other: 500 });
        expect(tokens(analyzeContextAnatomy({ contextSize: 500, contextWindow: 400, cacheRead: 9_999, messages })))
            .toMatchObject({ cached: 500, other: 0, headroom: 0 });
    });

    it('reports only inventory the session actually publishes', () => {
        const base = { contextSize: 100, contextWindow: 1_000, messages: [] };
        expect(analyzeContextAnatomy(base)!.inventory).toEqual({
            pinnedContexts: null, pinnedContextTokens: null, skills: null, workflows: null, mcpServers: null, mcpTools: null,
        });
        const metadata = {
            path: '', host: '',
            tools: ['Bash', 'mcp__a__x', 'mcp__b__y'],
            marketplaceSummary: {
                revision: 1, mcpCount: 1, skillCount: 1, workflowCount: 0,
                activeMcps: [{ id: 'm', name: 'm', serverName: 'm', locked: false, managedByAdmin: false }],
                activeSkills: [{ id: 's', name: 's', slug: 's', locked: false }],
                activeWorkflows: [],
                activeContexts: [{ id: 'c', name: 'c', slug: 'c', estimatedTokens: 250, locked: false }],
            },
        };
        expect(analyzeContextAnatomy({ ...base, metadata })!.inventory).toEqual({
            pinnedContexts: 1, pinnedContextTokens: 250, skills: 1, workflows: 0, mcpServers: 1, mcpTools: 2,
        });
        expect(analyzeContextAnatomy({ ...base, contextSize: 0 })).toBeNull();
    });
});
