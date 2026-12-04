import { describe, expect, it } from 'vitest';
import { buildReflectRecap } from './reflectRecap';

describe('reflectRecap', () => {
    const now = new Date(2026, 10, 26, 18, 0, 0).getTime();
    const dayMs = 24 * 60 * 60 * 1000;

    const sessions: any[] = [
        {
            id: 's-recent',
            createdAt: now - 2 * dayMs,
            updatedAt: now - 1 * dayMs,
            metadata: { flavor: 'claude', host: 'MacMini', machineId: 'm1', summary: { text: 'Ship v466', updatedAt: now } },
        },
        {
            id: 's-locked',
            createdAt: now - 1 * dayMs,
            updatedAt: now - 1000,
            metadata: { flavor: 'codex', host: 'MacMini', machineId: 'm1', summary: { text: 'Private note', updatedAt: now } },
        },
        {
            id: 's-old',
            createdAt: now - 20 * dayMs,
            updatedAt: now - 15 * dayMs,
            metadata: { flavor: 'agy', host: 'MacBook', machineId: 'm2', summary: { text: 'Older audit', updatedAt: now - 15 * dayMs } },
        },
    ];
    const machines: any[] = [
        { id: 'm1', metadata: { displayName: 'MacMini', host: 'MacMini' } },
        { id: 'm2', metadata: { displayName: 'MacBook', host: 'MacBook' } },
    ];

    it('filters by time range and strictly excludes locked sessions', () => {
        const recap7 = buildReflectRecap({
            sessions,
            machines,
            sessionMessages: {
                's-recent': {
                    messages: [
                        { kind: 'agent-text', id: 'a1', localId: null, createdAt: now, text: 'All **tests** passed!', isThinking: false },
                    ],
                },
            },
            rangeDays: 7,
            nowMs: now,
            excludedSessionIds: new Set(['s-locked']),
        });

        expect(recap7.totalSessions).toBe(1);
        expect(recap7.entries[0].title).toBe('Ship v466');
        expect(recap7.markdown).toContain('All tests passed!');
        expect(recap7.markdown).not.toContain('Private note');
        expect(recap7.markdown).not.toContain('Older audit');

        const recap30 = buildReflectRecap({
            sessions,
            machines,
            sessionMessages: {},
            rangeDays: 30,
            nowMs: now,
            excludedSessionIds: new Set(['s-locked']),
        });
        expect(recap30.totalSessions).toBe(2);
        expect(recap30.byDevice).toEqual({ MacMini: 1, MacBook: 1 });
    });
});
